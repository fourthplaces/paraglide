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
use paraglide::hub::{self, HubState};
use paraglide::mcp::{self, McpScope};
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
    /// Transparent local dev server (strictly loopback-only, per-run Bearer token, optional local auto-agent).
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
    },
    /// Shared zero-LLM Feedback Hub server (refuses to start until M3 signed token verification is configured).
    Serve {
        #[arg(long, default_value = "127.0.0.1:4321")]
        bind: SocketAddr,
        #[arg(long, default_value = "paraglide.db")]
        db: PathBuf,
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
        } => {
            if !bind.ip().is_loopback() {
                return Err(format!("paraglide dev refuses non-loopback bind address {bind}").into());
            }
            let bearer_token = token.unwrap_or_else(|| format!("pgdev_{}", Uuid::new_v4().simple()));
            let runner_token =
                runner_token.unwrap_or_else(|| format!("pgrun_{}", Uuid::new_v4().simple()));
            let store = ParaglideStore::open(&db)?;
            let workdir = std::env::current_dir()?;
            let state = HubState {
                store: Arc::new(Mutex::new(store)),
                wake: Arc::new(Notify::new()),
                bearer_token,
                runner_token,
                allowed_origins: allow_origins,
                local_mode: true,
                workdir,
            };
            hub::serve(bind, state, agent).await?;
        }
        Commands::Serve { .. } => {
            return Err(
                "paraglide serve requires M3 signed host/desktop Ed25519 token verification (fail-closed in M1; use `paraglide dev` for local loopback)."
                    .into(),
            );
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
                let val: serde_json::Value = serde_json::from_str(&raw)?;
                let fingerprint = val
                    .get("fingerprint")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("sputnik breach JSON missing non-empty `fingerprint`")?
                    .to_string();
                let summary = val
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("sputnik breach JSON missing non-empty `summary`")?
                    .to_string();
                let capture = Capture {
                    note: summary,
                    targets: vec![],
                    marks: vec![],
                    screenshots: Default::default(),
                    context: CaptureContext {
                        app,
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
                    fingerprint: Some(fingerprint),
                    privacy_mode: PrivacyMode::Standard,
                    capture,
                    consent: ConsentReceipt {
                        payload_sha256: sha,
                        target_repo: repo,
                        destination_visibility: DestinationVisibility::Private,
                    },
                };
                let auth = AuthContext {
                    principal: PrincipalId::new("sputnik", "sensor", "sputnik-qa"),
                    source: ReporterSource::E2eQa,
                    role: ReporterRole::QaAgent,
                };
                (auth, draft)
            } else {
                let draft: SubmissionDraft = serde_json::from_str(&raw)?;
                let auth = AuthContext {
                    principal: PrincipalId::new("cli", "local", "operator"),
                    source: ReporterSource::Human,
                    role: ReporterRole::Team,
                };
                (auth, draft)
            };
            let sub = store.upsert_submission(&auth, draft, now_secs())?;
            println!("{}", serde_json::to_string_pretty(&sub)?);
        }
    }
    Ok(())
}
