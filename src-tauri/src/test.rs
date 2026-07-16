// Prevent console window on Windows in release mode
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod vnc_manager;

use vnc_manager::{
    get_stores_data,
    launch_vnc_client,
    check_vnc_clients,
    ping_ip,
    debug_vnc_macos,
    find_moms_version,
};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_stores_data,
            launch_vnc_client,
            check_vnc_clients,
            ping_ip,
            debug_vnc_macos,
            find_moms_version,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
