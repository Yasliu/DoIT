// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod mcp_probe;

fn main() {
    if std::env::args_os().nth(1).is_some_and(|first| first == "mcp") {
        let rest: Vec<String> = std::env::args_os().skip(2).map(|arg| arg.to_string_lossy().into_owned()).collect();
        std::process::exit(mcp_probe::run(&rest));
    }
    doit_lib::run()
}
