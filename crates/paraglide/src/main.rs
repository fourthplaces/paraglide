#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use clap::{Parser, Subcommand};
use paraglide::domain::{
    canonical_consent_sha256, Capture, CaptureContext, ConsentReceipt, DestinationVisibility,
    PrincipalId, PrivacyMode, ReporterRole, ReporterSource, SubmissionDraft,
};
use paraglide::github::{self, LiveGitHubTransport};
use paraglide::hub::{self, mint_signed_token, HubState, SignedTokenClaims};
use paraglide::mcp::{self, McpScope};
use paraglide::pull::{self, PullConfig};
use paraglide::store::{AuthContext, ParaglideStore};
use tokio::sync::Notify;
use uuid::Uuid;

#[derive(Parser)]
#[command(
    name = "paraglide",
    version,
    about = "Visual feedback channel and Honeycomb-coordinated ticket-to-PR flywheel."
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Transparent local dev server (strictly loopback-only, per-run Bearer tokens, optional local agent & GitHub issue sync).
    Dev {
        #[arg(long, default_value = "127.0.0.1:4321")]
        bind: SocketAddr,
        #[arg(long, default_value = ".paraglide/paraglide.db")]
        db: PathBuf,
        /// Per-run reporter bearer token (auto-generated random UUIDv4 if omitted).
        #[arg(long, env = "PARAGLIDE_DEV_TOKEN")]
        token: Option<String>,
        /// Separate per-run runner bearer token (auto-generated random UUIDv4 if omitted).
        #[arg(long, env = "PARAGLIDE_RUNNER_TOKEN")]
        runner_token: Option<String>,
        /// Allowed local browser origins (e.g. `http://localhost:5173`).
        #[arg(long = "allow-origin")]
        allow_origins: Vec<String>,
        /// Optional local agent command invoked automatically behind the scenes on every capture.
        #[arg(long, env = "PARAGLIDE_LOCAL_AGENT")]
        agent: Option<String>,
        /// Sync incoming feedback into real GitHub Issues via `gh` / `GITHUB_TOKEN`.
        #[arg(long, env = "PARAGLIDE_SYNC_GITHUB")]
        sync_github: bool,
        /// Optional GitHub repo override (`owner/repo`) when syncing issues from local dev.
        #[arg(long, env = "PARAGLIDE_GITHUB_REPO")]
        github_repo: Option<String>,
    },
    /// Shared zero-LLM Feedback Hub for staging & production (strictly requires signed host tokens).
    Serve {
        #[arg(long, default_value = "127.0.0.1:4321")]
        bind: SocketAddr,
        #[arg(long, default_value = "paraglide.db")]
        db: PathBuf,
        /// HMAC-SHA256 signing secret (>= 16 chars) shared with host backends for minting reporter tokens.
        #[arg(long, env = "PARAGLIDE_SIGNING_SECRET")]
        signing_secret: Option<String>,
        /// Runner bearer token used by `paraglide pull` workers (Mac Studio / CI).
        #[arg(long, env = "PARAGLIDE_RUNNER_TOKEN")]
        runner_token: Option<String>,
        /// Allowed browser origins (e.g. `https://app.dev.omono.io`, `https://app.omono.io`).
        #[arg(long = "allow-origin")]
        allow_origins: Vec<String>,
        /// Enable real GitHub Issue syncing from the Honeycomb outbox.
        #[arg(long, env = "PARAGLIDE_SYNC_GITHUB")]
        sync_github: bool,
        /// Optional default GitHub repo override (`owner/repo`).
        #[arg(long, env = "PARAGLIDE_GITHUB_REPO")]
        github_repo: Option<String>,
    },
    /// Stateless Mac Studio / CI pull worker claiming cases from a Paraglide Hub and executing `--exec`.
    Pull {
        #[arg(long, env = "PARAGLIDE_HUB_URL")]
        hub: String,
        #[arg(long, env = "PARAGLIDE_RUNNER_TOKEN")]
        token: String,
        #[arg(long, default_value = "mac-studio")]
        worker_id: String,
        /// Filter to specific repositories (repeatable, e.g. `--repo fourthplaces/omono`).
        #[arg(long = "repo")]
        repos: Vec<String>,
        #[arg(long, default_value_t = 2)]
        concurrency: usize,
        /// Command to execute per claimed case (receives `PARAGLIDE_JOB_FILE`, `PARAGLIDE_CASE_ID`, etc.).
        #[arg(long)]
        exec: String,
        #[arg(long, default_value_t = 600)]
        ttl_secs: u64,
        #[arg(long, default_value_t = 5)]
        poll_secs: u64,
        /// Claim and process at most one job (useful for CI and tests).
        #[arg(long)]
        once: bool,
    },
    /// Mint a short-lived HMAC-SHA256 signed reporter token for staging/production hosts.
    MintToken {
        #[arg(long, env = "PARAGLIDE_SIGNING_SECRET")]
        secret: String,
        #[arg(long, default_value = "web")]
        issuer: String,
        #[arg(long)]
        host: String,
        #[arg(long)]
        subject: String,
        #[arg(long, default_value = "team")]
        role: String,
        #[arg(long, default_value_t = 86400)]
        ttl_secs: u64,
    },
    /// 6-tool stdio JSON-RPC 2.0 MCP server (supports single-case worker scoping via --case).
    Mcp {
        #[arg(long, default_value = ".paraglide/paraglide.db")]
        db: PathBuf,
        #[arg(long)]
        case: Option<String>,
        #[arg(long)]
        epoch: Option<u64>,
    },
    /// Submit a visual/QA report JSON (or a Sputnik breach JSON with --from-sputnik) into Paraglide.
    Submit {
        file: PathBuf,
        #[arg(long, default_value = ".paraglide/paraglide.db")]
        db: PathBuf,
        #[arg(long)]
        repo: String,
        #[arg(long, default_value = "sputnik")]
        app: String,
        #[arg(long)]
        from_sputnik: bool,
    },
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    match cli.command {
        Commands::Dev {
            bind,
            db,
            token,
            runner_token,
            allow_origins,
            agent,
            sync_github,
            github_repo,
        } => {
            if !bind.ip().is_loopback() {
                return Err(format!("paraglide dev refuses non-loopback bind address {bind}").into());
            }
            let bearer_token = token.unwrap_or_else(|| format!("pgdev_{}", Uuid::new_v4().simple()));
            let runner_token =
                runner_token.unwrap_or_else(|| format!("pgrun_{}", Uuid::new_v4().simple()));
            let store = ParaglideStore::open(&db)?;
            let workdir = std::env::current_dir()?;
            let store_arc = Arc::new(Mutex::new(store));
            let wake = Arc::new(Notify::new());
            if sync_github {
                let transport = Arc::new(LiveGitHubTransport::from_env());
                github::spawn_github_reconciler(store_arc.clone(), wake.clone(), transport, github_repo);
            }
            let state = HubState {
                store: store_arc,
                wake,
                bearer_token,
                runner_token,
                signing_secret: None,
                allowed_origins: allow_origins,
                local_mode: true,
                workdir,
            };
            hub::serve(bind, state, db, agent).await?;
        }
        Commands::Serve {
            bind,
            db,
            signing_secret,
            runner_token,
            allow_origins,
            sync_github,
            github_repo,
        } => {
            let secret = signing_secret
                .filter(|s| s.len() >= 16)
                .ok_or("paraglide serve fails closed without --signing-secret / PARAGLIDE_SIGNING_SECRET (>= 16 chars)")?;
            let r_token = runner_token
                .filter(|s| s.len() >= 16)
                .ok_or("paraglide serve fails closed without --runner-token / PARAGLIDE_RUNNER_TOKEN (>= 16 chars)")?;
            let store = ParaglideStore::open(&db)?;
            let workdir = std::env::current_dir()?;
            let store_arc = Arc::new(Mutex::new(store));
            let wake = Arc::new(Notify::new());
            if sync_github {
                let transport = Arc::new(LiveGitHubTransport::from_env());
                github::spawn_github_reconciler(store_arc.clone(), wake.clone(), transport, github_repo);
            }
            let state = HubState {
                store: store_arc,
                wake,
                bearer_token: String::new(),
                runner_token: r_token,
                signing_secret: Some(secret),
                allowed_origins: allow_origins,
                local_mode: false,
                workdir,
            };
            hub::serve(bind, state, db, None).await?;
        }
        Commands::Pull {
            hub,
            token,
            worker_id,
            repos,
            concurrency,
            exec,
            ttl_secs,
            poll_secs,
            once,
        } => {
            let workdir = std::env::current_dir()?;
            pull::run_pull_loop(PullConfig {
                hub_url: hub,
                runner_token: token,
                worker_id,
                repos,
                concurrency,
                exec_cmd: exec,
                workdir,
                ttl_secs,
                poll_secs,
                once,
            })
            .await?;
        }
        Commands::MintToken {
            secret,
            issuer,
            host,
            subject,
            role,
            ttl_secs,
        } => {
            let parsed_role = match role.trim().to_ascii_lowercase().as_str() {
                "team" => ReporterRole::Team,
                "beta" | "beta_tester" => ReporterRole::BetaTester,
                "qa" | "qa_agent" => ReporterRole::QaAgent,
                other => return Err(format!("unknown role '{other}' (expected team|beta|qa)").into()),
            };
            let source = if parsed_role == ReporterRole::QaAgent {
                ReporterSource::E2eQa
            } else {
                ReporterSource::Human
            };
            let claims = SignedTokenClaims {
                issuer,
                host_id: host,
                subject,
                source,
                role: parsed_role,
                exp: now_secs().saturating_add(ttl_secs),
            };
            let tok = mint_signed_token(&secret, &claims)?;
            println!("{tok}");
        }
        Commands::Mcp { db, case, epoch } => {
            let scope = McpScope {
                pinned_case_id: case,
                pinned_lease_epoch: epoch,
            };
            mcp::run_stdio(&db, scope).await?;
        }
        Commands::Submit {
            file,
            db,
            repo,
            app,
            from_sputnik,
        } => {
            let raw = std::fs::read_to_string(&file)?;
            let mut store = ParaglideStore::open(&db)?;
            let (auth, draft) = if from_sputnik {
                let v: serde_json::Value = serde_json::from_str(&raw)?;
                let fp = v
                    .get("fingerprint")
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("sputnik breach JSON missing required non-empty `fingerprint`")?
                    .to_string();
                let summary = v
                    .get("summary")
                    .or_else(|| v.get("message"))
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("sputnik breach JSON missing required non-empty `summary`/`message`")?
                    .to_string();
                let route = v
                    .get("route")
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let capture = Capture {
                    note: summary,
                    targets: vec![],
                    marks: vec![],
                    screenshots: Default::default(),
                    context: CaptureContext {
                        app,
                        route,
                        ..Default::default()
                    },
                };
                let sha = canonical_consent_sha256(
                    &capture,
                    &repo,
                    DestinationVisibility::Private,
                    PrivacyMode::Standard,
                )?;
                let draft = SubmissionDraft {
                    submission_id: format!("sputnik-{}", Uuid::new_v4().simple()),
                    session_id: None,
                    follows_case_id: None,
                    fingerprint: Some(fp),
                    privacy_mode: PrivacyMode::Standard,
                    capture,
                    consent: ConsentReceipt {
                        payload_sha256: sha,
                        target_repo: repo,
                        destination_visibility: DestinationVisibility::Private,
                    },
                };
                let auth = AuthContext {
                    principal: PrincipalId::new("sputnik", "sensor", "sputnik-bot"),
                    source: ReporterSource::E2eQa,
                    role: ReporterRole::QaAgent,
                };
                (auth, draft)
            } else {
                let draft: SubmissionDraft = serde_json::from_str(&raw)?;
                let auth = AuthContext {
                    principal: PrincipalId::new("cli", "localhost", "cli-user"),
                    source: ReporterSource::Human,
                    role: ReporterRole::Team,
                };
                (auth, draft)
            };
            let sub = store.upsert_submission(&auth, draft, now_secs())?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "submission_id": sub.submission_id,
                    "case_id": sub.case_id,
                }))?
            );
        }
    }
    Ok(())
}
