use std::path::{Path, PathBuf};

use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "alloy-model-check",
    version,
    about = "Stage and natively check literate Alloy models and change overlays"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Model {
        #[command(subcommand)]
        command: ModelCommand,
    },
}

#[derive(Subcommand)]
enum ModelCommand {
    Check {
        /// Optional target to check: "core" or an active change id with model files
        target: Option<String>,
        #[arg(long, default_value = ".")]
        root: PathBuf,
    },
    /// Stage a target with write-through symlinks and open its model files in the Alloy GUI
    Gui {
        /// Target to open: "core" or an active change id with model files
        target: String,
        /// Optional module paths relative to alloy/ (for example: core.md sub/part.md)
        files: Vec<String>,
    },
}

fn main() {
    let cli = Cli::parse();
    match cli.command {
        Command::Model {
            command: ModelCommand::Check { target, root },
        } => std::process::exit(alloy_model_check::run_model_check(&root, target.as_deref())),
        Command::Model {
            command: ModelCommand::Gui { target, files },
        } => std::process::exit(alloy_model_check::run_model_gui(
            Path::new("."),
            &target,
            &files,
        )),
    }
}
