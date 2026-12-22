#![forbid(unsafe_code)]

//! Stateless Mac Studio / CI pull worker (`paraglide pull --hub ... --exec ...`).
//!
//! Claims work from a local or remote Paraglide Hub via `POST /v1/runner/claim`, writes a
//! temporary job bundle (always deleted on exit), invokes `--exec` with `PARAGLIDE_*` env vars,
//! and reports outcomes back to the Hub cleanly.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::domain::GradePacket;
use crate::store::ClaimedJob;

#[derive(Debug, Deserialize)]
struct WorkerReceipt {
    head_sha: String,
    checks_passed: bool,
    conservative_score_over_11: f32,
    blockers: u32,
    sheet_md: String,
    #[serde(default)]
    recorded_at: Option<u64>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct PullConfig {
    pub hub_url: String,
    pub runner_token: String,
    pub worker_id: String,
    pub repos: Vec<String>,
    pub concurrency: usize,
    pub exec_cmd: String,
    pub workdir: PathBuf,
    pub ttl_secs: u64,
    pub poll_secs: u64,
    pub once: bool,
}

pub async fn run_pull_loop(cfg: PullConfig) -> Result<(), Box<dyn std::error::Error>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()?;
    let sem = Arc::new(Semaphore::new(cfg.concurrency.max(1)));
    let claim_url = format!("{}/v1/claim", cfg.hub_url.trim_end_matches('/'));

    eprintln!(
        "paraglide pull: worker='{}' hub={} repos={:?} concurrency={}",
        cfg.worker_id, cfg.hub_url, cfg.repos, cfg.concurrency
    );

    loop {
        let permit = sem.clone().acquire_owned().await?;
        let resp = client
            .post(&claim_url)
            .bearer_auth(&cfg.runner_token)
            .json(&serde_json::json!({
                "worker_id": cfg.worker_id,
                "repos": cfg.repos,
                "ttl_secs": cfg.ttl_secs,
            }))
            .send()
            .await;

        match resp {
            Ok(r) if r.status() == reqwest::StatusCode::NO_CONTENT => {
                drop(permit);
                if cfg.once {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_secs(cfg.poll_secs.max(1))).await;
            }
            Ok(r) if r.status().is_success() => {
                let job: ClaimedJob = r.json().await?;
                let cfg_clone = cfg.clone();
                let client_clone = client.clone();
                let handle = tokio::spawn(async move {
                    let _permit = permit;
                    execute_claimed_job(&cfg_clone, &client_clone, job).await;
                });
                if cfg.once {
                    let _ = handle.await;
                    return Ok(());
                }
            }
            Ok(r) => {
                drop(permit);
                let status = r.status();
                let body = r.text().await.unwrap_or_default();
                eprintln!("paraglide pull: claim returned {status}: {body}");
                if cfg.once {
                    return Err(format!("claim failed with HTTP {status}").into());
                }
                tokio::time::sleep(Duration::from_secs(cfg.poll_secs.max(2))).await;
            }
            Err(e) => {
                drop(permit);
                eprintln!("paraglide pull: hub request error: {e}");
                if cfg.once {
                    return Err(e.into());
                }
                tokio::time::sleep(Duration::from_secs(cfg.poll_secs.max(2))).await;
            }
        }
    }
}

async fn execute_claimed_job(cfg: &PullConfig, client: &reqwest::Client, job: ClaimedJob) {
    let tmp_dir = cfg.workdir.join(".paraglide");
    let _ = std::fs::create_dir_all(&tmp_dir);
    let job_path = tmp_dir.join(format!("pull-job-{}.json", job.case.case_id));
    let receipt_path = tmp_dir.join(format!("pull-receipt-{}.json", job.case.case_id));
    let _ = std::fs::remove_file(&receipt_path);
    if let Ok(json) = serde_json::to_string_pretty(&job) {
        let _ = std::fs::write(&job_path, json);
    }

    eprintln!(
        "paraglide pull: running case={} repo={} epoch={}",
        job.case.case_id, job.case.target_repo, job.lease_epoch
    );

    let mut cmd = Command::new("sh");
    cmd.arg("-c")
        .arg(&cfg.exec_cmd)
        .current_dir(&cfg.workdir)
        .env("PARAGLIDE_JOB_FILE", &job_path)
        .env("PARAGLIDE_RECEIPT_FILE", &receipt_path)
        .env("PARAGLIDE_CASE_ID", &job.case.case_id)
        .env("PARAGLIDE_LEASE_EPOCH", job.lease_epoch.to_string())
        .env("PARAGLIDE_REPO", &job.case.target_repo)
        .env("PARAGLIDE_HUB_URL", &cfg.hub_url)
        .env("PARAGLIDE_RUNNER_TOKEN", &cfg.runner_token)
        .kill_on_drop(true);

    let run_timeout = Duration::from_secs(cfg.ttl_secs.saturating_sub(30).max(30));
    let status = match cmd.spawn() {
        Ok(mut child) => match tokio::time::timeout(run_timeout, child.wait()).await {
            Ok(Ok(s)) => Ok(s),
            Ok(Err(e)) => Err(format!("wait error: {e}")),
            Err(_) => {
                let _ = child.kill().await;
                Err(format!("timed out after {}s", run_timeout.as_secs()))
            }
        },
        Err(e) => Err(format!("spawn error: {e}")),
    };

    let receipt = std::fs::read_to_string(&receipt_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WorkerReceipt>(&raw).ok());

    // Always delete temporary job and receipt files on exit.
    let _ = std::fs::remove_file(&job_path);
    let _ = std::fs::remove_file(&receipt_path);

    let event_url = format!(
        "{}/v1/cases/{}/events",
        cfg.hub_url.trim_end_matches('/'),
        job.case.case_id
    );
    match status {
        Ok(s) if s.success() => {
            if let Some(r) = receipt {
                let grade = GradePacket {
                    head_sha: r.head_sha,
                    checks_passed: r.checks_passed,
                    conservative_score_over_11: r.conservative_score_over_11,
                    blockers: r.blockers,
                    sheet_md: r.sheet_md,
                    recorded_at: r.recorded_at.unwrap_or_else(now_secs),
                };
                let _ = client
                    .post(&event_url)
                    .bearer_auth(&cfg.runner_token)
                    .json(&serde_json::json!({
                        "kind": "grade",
                        "lease_epoch": job.lease_epoch,
                        "grade": grade,
                    }))
                    .send()
                    .await;
            } else {
                let _ = client
                    .post(&event_url)
                    .bearer_auth(&cfg.runner_token)
                    .json(&serde_json::json!({
                        "kind": "resolve_local",
                        "lease_epoch": job.lease_epoch,
                        "summary": format!("Completed by worker {}", cfg.worker_id),
                    }))
                    .send()
                    .await;
            }
        }
        Ok(s) => {
            let _ = client
                .post(&event_url)
                .bearer_auth(&cfg.runner_token)
                .json(&serde_json::json!({
                    "kind": "attempt_failed",
                    "worker_id": cfg.worker_id,
                    "lease_epoch": job.lease_epoch,
                    "reason": format!("worker exited with status {s}"),
                }))
                .send()
                .await;
        }
        Err(msg) => {
            let _ = client
                .post(&event_url)
                .bearer_auth(&cfg.runner_token)
                .json(&serde_json::json!({
                    "kind": "attempt_failed",
                    "worker_id": cfg.worker_id,
                    "lease_epoch": job.lease_epoch,
                    "reason": msg,
                }))
                .send()
                .await;
        }
    }
}
