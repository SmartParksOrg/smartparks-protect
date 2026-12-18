"""Versioned API routers. Everything under /api/v1 (decision D29)."""

from fastapi import APIRouter

from protect_api.auth.routes import router as auth_router
from protect_api.oauth.routes import router as oauth_router
from protect_api.realtime import router as realtime_router
from protect_api.routers.admin import router as admin_router
from protect_api.routers.admin_traffic import router as admin_traffic_router
from protect_api.routers.analyses import router as analyses_router
from protect_api.routers.analytics import router as analytics_router
from protect_api.routers.assignments import router as assignments_router
from protect_api.routers.attention import router as attention_router
from protect_api.routers.automations import admin_router as admin_automations_router
from protect_api.routers.automations import router as automations_router
from protect_api.routers.backups import router as backups_router
from protect_api.routers.biodiversity import router as biodiversity_router
from protect_api.routers.catalog import router as catalog_router
from protect_api.routers.control import router as control_router
from protect_api.routers.coverage import router as coverage_router
from protect_api.routers.curation import router as curation_router
from protect_api.routers.data import router as data_router
from protect_api.routers.data_sources import router as data_sources_router
from protect_api.routers.devices import router as devices_router
from protect_api.routers.entities import router as entities_router
from protect_api.routers.environment import router as environment_router
from protect_api.routers.events import admin_router as admin_events_router
from protect_api.routers.events import router as events_router
from protect_api.routers.exports import router as exports_router
from protect_api.routers.feature_files import router as feature_files_router
from protect_api.routers.field_bundle import router as field_bundle_router
from protect_api.routers.gateways import admin_router as admin_gateways_router
from protect_api.routers.gateways import router as gateways_router
from protect_api.routers.groups import router as groups_router
from protect_api.routers.ingest import router as ingest_router
from protect_api.routers.integrations import router as integrations_router
from protect_api.routers.layers import router as layers_router
from protect_api.routers.log_files import router as log_files_router
from protect_api.routers.map import router as map_router
from protect_api.routers.map_config import router as map_config_router
from protect_api.routers.mcp_actions import admin_router as admin_ai_policy_router
from protect_api.routers.mcp_actions import router as mcp_actions_router
from protect_api.routers.network import router as network_router
from protect_api.routers.offload import router as offload_router
from protect_api.routers.permissions import router as permissions_router
from protect_api.routers.platform import router as platform_router
from protect_api.routers.project_data_sources import router as project_data_sources_router
from protect_api.routers.project_devices import router as project_devices_router
from protect_api.routers.projects import router as projects_router
from protect_api.routers.public_data import router as public_data_router
from protect_api.routers.records import router as records_router
from protect_api.routers.rules import router as rules_router
from protect_api.routers.search import router as search_router
from protect_api.routers.setting_batches import router as setting_batches_router
from protect_api.routers.settings_files import router as settings_files_router

v1_router = APIRouter()
for router in (
    auth_router,
    oauth_router,
    permissions_router,
    projects_router,
    entities_router,
    groups_router,
    devices_router,
    assignments_router,
    project_data_sources_router,
    project_devices_router,
    catalog_router,
    data_sources_router,
    admin_router,
    environment_router,
    ingest_router,
    attention_router,
    data_router,
    network_router,
    map_router,
    map_config_router,
    records_router,
    analytics_router,
    exports_router,
    analyses_router,
    rules_router,
    events_router,
    admin_events_router,
    automations_router,
    admin_automations_router,
    control_router,
    setting_batches_router,
    curation_router,
    log_files_router,
    settings_files_router,
    offload_router,
    field_bundle_router,
    layers_router,
    feature_files_router,
    biodiversity_router,
    public_data_router,
    integrations_router,
    gateways_router,
    admin_gateways_router,
    coverage_router,
    backups_router,
    platform_router,
    mcp_actions_router,
    admin_ai_policy_router,
    admin_traffic_router,
    realtime_router,
    search_router,
):
    v1_router.include_router(router)
