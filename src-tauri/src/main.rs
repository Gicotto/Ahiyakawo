// Prevent console window on Windows in release mode
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod vnc_manager;
mod snet;
mod smartice;
mod outlook;
mod meraki;
mod expandshare;
mod ecobee;

use vnc_manager::{
    get_stores_data,
    launch_vnc_client,
    check_vnc_clients,
    launch_ultravnc_client,
    check_ultravnc_available,
    ping_ip,
    debug_vnc_macos,
    find_moms_version,
    find_moms_beta_version,
    get_networks,
    get_oms_clients,
    get_corporate_clients,
    get_oms_clients_cache,
    get_intune_clients_cache,
    refresh_single_store,
    refresh_single_intune_network,
    resolve_duplicate_devices,
    clear_disk_cache,
    send_test_page,
    get_coda_store_links,
    get_meraki_uplinks,
    load_config_from_webhook,
    save_ahiyakawo_key,
    has_ahiyakawo_key,
    clear_ahiyakawo_key,
    submit_github_issue,
    get_default_shell,
    write_app_log,
    log_to_file,
    // POS Store Manager
    pos_save_moms_credentials,
    pos_has_moms_credentials,
    pos_clear_moms_credentials,
    pos_save_cookies,
    pos_has_cookies,
    pos_validate_session,
    pos_auto_fetch_cookies,
    pos_prefetch_all_cookies,
    pos_get_uwu_stores,
    pos_get_store_list,
    pos_get_store_data,
    pos_get_front_office_url,
    pos_find_active_pauses,
    pos_save_store_hours,
    pos_save_online_availability,
    pos_save_tpop_availability,
    pos_save_holiday_hours,
    pos_list_menu_items,
    pos_list_modifiers,
    pos_get_item_availability,
    pos_save_item_availability,
    pos_get_modifier_availability,
    pos_save_modifier_availability,
    pos_get_fundraisers,
    pos_get_fundraiser_config,
    pos_get_fundraiser_report,
    pos_bulk_fundraisers,
    pos_get_coupons,
    pos_get_discount_report,
    pos_get_order_list_day,
    pos_get_order_detail,
    pos_aggregate_coupon_usage,
    pos_get_schedule,
    pos_bulk_schedules,
    pos_bulk_orders_summary,
    pos_bulk_discount_reports,
    pos_get_transfers,
    pos_get_transfer,
    pos_bulk_transfers,
};

use snet::{
    snet_save_credentials,
    snet_has_credentials,
    snet_clear_credentials,
    snet_prewarm,
    snet_refresh_cache,
    snet_list_deny_actions,
    snet_list_ivrs,
    snet_list_dids,
    snet_get_dids_for_store,
    snet_get_did_status,
    snet_pause_did,
    snet_resume_did,
    snet_get_ivr,
    snet_save_ivr,
    snet_bulk_pause,
    snet_list_extensions,
    snet_list_ring_groups,
    snet_active_pauses,
    SnetState,
};

use smartice::{
    smartice_save_credentials,
    smartice_has_credentials,
    smartice_clear_credentials,
    smartice_create_coupon,
    SmartIceState,
};

use outlook::{
    outlook_config_status,
    outlook_scan_rules,
    outlook_set_redirects,
    outlook_remove_rules,
    OutlookState,
};

use meraki::{
    meraki_find_subnet,
    meraki_find_mac,
    meraki_client_events,
};

use expandshare::{
    expandshare_save_credentials,
    expandshare_has_credentials,
    expandshare_clear_credentials,
    expandshare_root,
    expandshare_children,
    expandshare_location_report,
    expandshare_checklist,
    expandshare_task_history,
    expandshare_all_stores,
    expandshare_all_training,
    expandshare_location_members,
    expandshare_user_learningtracks,
    ExpandShareState,
};

use ecobee::{
    ecobee_save_credentials,
    ecobee_has_credentials,
    ecobee_clear_credentials,
    ecobee_list_buildings,
    ecobee_get_thermostats,
    ecobee_set_setpoints,
    ecobee_bulk_set_setpoints,
    ecobee_set_schedule,
    ecobee_bulk_set_schedule,
    ecobee_bulk_set_all,
    ecobee_set_passcode,
    ecobee_bulk_set_passcode,
    EcobeeState,
};

fn main() {
    log_to_file("info", "──── AhiyakawoVNC starting ────");

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_pty::init())
        .manage(reqwest::Client::new())
        .manage(tokio::sync::Mutex::new(SnetState::new()))
        .manage(tokio::sync::Mutex::new(SmartIceState::new()))
        .manage(tokio::sync::Mutex::new(OutlookState::new()))
        .manage(tokio::sync::Mutex::new(ExpandShareState::new()))
        .manage(tokio::sync::Mutex::new(EcobeeState::new()))
        .invoke_handler(tauri::generate_handler![
            get_stores_data,
            launch_vnc_client,
            check_vnc_clients,
            launch_ultravnc_client,
            check_ultravnc_available,
            ping_ip,
            debug_vnc_macos,
            find_moms_version,
            find_moms_beta_version,
            get_networks,
            get_oms_clients,
            get_corporate_clients,
            get_oms_clients_cache,
            get_intune_clients_cache,
            refresh_single_store,
            refresh_single_intune_network,
            resolve_duplicate_devices,
            clear_disk_cache,
            send_test_page,
            get_coda_store_links,
            get_meraki_uplinks,
            load_config_from_webhook,
            save_ahiyakawo_key,
            has_ahiyakawo_key,
            clear_ahiyakawo_key,
            submit_github_issue,
            get_default_shell,
            write_app_log,
            // POS Store Manager
            pos_save_moms_credentials,
            pos_has_moms_credentials,
            pos_clear_moms_credentials,
            pos_save_cookies,
            pos_has_cookies,
            pos_validate_session,
            pos_auto_fetch_cookies,
            pos_prefetch_all_cookies,
            pos_get_uwu_stores,
            pos_get_store_list,
            pos_get_store_data,
            pos_get_front_office_url,
    pos_find_active_pauses,
            pos_save_store_hours,
            pos_save_online_availability,
            pos_save_tpop_availability,
            pos_save_holiday_hours,
            pos_list_menu_items,
            pos_list_modifiers,
            pos_get_item_availability,
            pos_save_item_availability,
            pos_get_modifier_availability,
            pos_save_modifier_availability,
            pos_get_fundraisers,
            pos_get_fundraiser_config,
            pos_get_fundraiser_report,
            pos_bulk_fundraisers,
            pos_get_coupons,
            pos_get_discount_report,
            pos_get_order_list_day,
            pos_get_order_detail,
            pos_aggregate_coupon_usage,
            pos_get_schedule,
            pos_bulk_schedules,
            pos_bulk_orders_summary,
            pos_bulk_discount_reports,
            pos_get_transfers,
            pos_get_transfer,
            pos_bulk_transfers,
            // Snet PBX
            snet_save_credentials,
            snet_has_credentials,
            snet_clear_credentials,
            snet_prewarm,
            snet_refresh_cache,
            snet_list_deny_actions,
            snet_list_ivrs,
            snet_list_dids,
            snet_get_dids_for_store,
            snet_get_did_status,
            snet_pause_did,
            snet_resume_did,
            snet_get_ivr,
            snet_save_ivr,
            snet_bulk_pause,
            snet_list_extensions,
            snet_list_ring_groups,
            snet_active_pauses,
            // SmartICE coupons
            smartice_save_credentials,
            smartice_has_credentials,
            smartice_clear_credentials,
            smartice_create_coupon,
            // Outlook (Microsoft Graph) — rule detection + redirects
            outlook_config_status,
            outlook_scan_rules,
            outlook_set_redirects,
            outlook_remove_rules,
            // Meraki — subnet + MAC lookups
            meraki_find_subnet,
            meraki_find_mac,
            meraki_client_events,
            // ExpandShare — hierarchy overviews + checklists
            expandshare_save_credentials,
            expandshare_has_credentials,
            expandshare_clear_credentials,
            expandshare_root,
            expandshare_children,
            expandshare_location_report,
            expandshare_checklist,
            expandshare_task_history,
            expandshare_all_stores,
            expandshare_all_training,
            expandshare_location_members,
            expandshare_user_learningtracks,
            // ecobee — thermostat setpoints across stores
            ecobee_save_credentials,
            ecobee_has_credentials,
            ecobee_clear_credentials,
            ecobee_list_buildings,
            ecobee_get_thermostats,
            ecobee_set_setpoints,
            ecobee_bulk_set_setpoints,
            ecobee_set_schedule,
            ecobee_bulk_set_schedule,
            ecobee_bulk_set_all,
            ecobee_set_passcode,
            ecobee_bulk_set_passcode,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::runtime::Runtime;

    #[test]
    fn test_find_moms_version() {
        let rt = Runtime::new().unwrap();
        let result = rt.block_on(find_moms_version()); // run async function
        println!("find_moms_version returned: {:?}", result);
    }

    #[test]
    fn test_find_moms_beta_version() {
        let rt = Runtime::new().unwrap();
        let result = rt.block_on(find_moms_beta_version()); // run async function
        println!("find_moms_version_beta returned: {:?}", result);
    }

    #[test]
    fn test_get_networks() {
        let rt = Runtime::new().unwrap();
        let result = rt.block_on(get_networks());
        println!("Query Meraki returned: {:?}", result)
    }    

    // get_oms_clients now requires Tauri's AppHandle + State<reqwest::Client>
    // and cannot be called outside of the Tauri runtime.  Run the app and use
    // the UI to exercise this command.
    #[test]
    #[ignore]
    fn test_get_oms_clients() {}

}
