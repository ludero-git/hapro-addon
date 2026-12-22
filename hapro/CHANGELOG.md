## v1.8.3 23/12/2026
### Fixed
- Bypass local supervisor shenanigans on webhooks

## v1.8.2 22/12/2026
### Fixed
- Improved greenflux yaml detection by reducing false positives

## v1.8.1 22/12/2026
### Added
- Greenflux webhook mechanism 

## v1.8.0 15/12/2026
### Added
- Changed distribution mechanism to shrink git package by removing the integration.

### Fixed
- Fixed update icons not loading properly

## v1.7.8 04/12/2026
### Fixed
- Fixed check for updates endpoint to support new marketplace api with fallback to older hacs api
- Fixed check for updates to use new /store/reload endpoint with fallback to ulder /addons/reload

## v1.7.7 03/12/2026
### Added
- Added support for ems status

## v1.7.6 27/11/2026
### Fixed
- Give priority to the newer v3 dashboards
- Fixed an issue where ingress panels were not loading in the performance profile

## v1.7.5 27/11/2026
### Added
- Update integration to v0.4.0

## v1.7.4 27/11/2026
### Added
- Added support for debug path

## v1.7.3 13/11/2026
### Added
- Update integration to v0.3.7

## v1.7.2 10/11/2026
### Added
- Update integration to v0.3.6

## v1.7.1 10/11/2026
### Added
- Update integration to v0.3.5

## v1.7.0 09/11/2026
### Fixed
- Hotfix for 2026.11 header injection issue due to newer auth schemes

## v1.6.21 03/11/2026
### Added
- Update integration to v0.3.2

## v1.6.20 02/11/2026
### Added
- Update integration to v0.3.1
## v1.6.19 29/10/2026
### Added
- Support for EMS contact info

## v1.6.18 27/10/2026
### Added
- Update integration to v0.3.0

## v1.6.17 21/10/2026
### Changed
- Expand signed MCP file tools to Home Assistant config and local add-ons; access www under config/www. Retain path confinement and per-operation approval for writes and deletions.
- Forward HA-MCP's native file tools without adding Hapro filesystem tools; file permissions and approval grants remain enforced by the Hapro API.

### Added
- Expose www file listing/reading and exact file create/replace/delete through the signed MCP bridge.
- Require Hapro-signed, single-operation user consent for file writes and deletion; enforce relative paths, no symlinks and existing-file hash checks.
- Preserve native MCP tools and sessions while adding the bridge tool catalog.
- Enable remote device management through Hapro by routing authorized MCP requests to the device's local HA-MCP server, subject to configured permissions.

## v1.6.16 23/09/2026
### Added
- Update integration to v0.2.1
## v1.6.15 23/09/2026
### Added
- Support for using trusted_networks as well as header auth
- Custom js for showing a proper error page when the VG is not configured yet

## v1.6.14 08/09/2026
### Added
- Apply inventory api for getting more information from the ems

## v1.6.13 07/09/2026
### Fixed
- Bumped app role to admin

## v1.6.12 04/09/2026
### Added
- Added endpoints to check for updates and get the status of the updates check

### Fixed
- Fixed permissions by using HA admin instead of manager

## v1.6.11 04/09/2026
### Added
- Update integration to v0.2.0

## v1.6.10 19/08/2026
### Added
- Update integration to v0.1.9

## v1.6.9 19/08/2026
### Added
- Option to auto-restart Home Assistant to apply new Virtual Grid integration version (enabled by default)

## v1.6.8 17/08/2026
### Added
- Update integration to v0.1.8

## v1.6.7 13/08/2026
### Added
- Added notification retry mechanism including 401 auth refresh

## v1.6.6 12/08/2026
### Added
- Update integration to v0.1.7

## v1.6.5 10/08/2026
### Added
- Update integration to v0.1.6

## v1.6.4 07/08/2026
### Added
- Update integration to v0.1.5

## v1.6.2 06/08/2026
### Added
- Update integration to v0.1.4

## v1.6.1 05/08/2026
### Added
- Update integration to v0.1.3

## v1.6.0 05/08/2026
### Added
- Improved stability
- Closed memory leaks
- Added maintenance and ssh endpoints
- Fix for file updates

## v1.5.4 29/07/2026
### Added
- Update integration to v0.1.2

## v1.5.3 17/07/2026
### Added
- Update integration to v0.1.1
## v1.5.2 30/06/2026
### Added
- Added a version check to avoid notifying about unnecessary restarts when the integration version is already up to date

### Fixed
- Fixed the path for the ludero integration to be installed in the correct location for HA on newer versions to recognize it

## v1.5.1 22/06/2026
### Added
- Fixed an build error

## v1.5.0 22/06/2026
### Added
- Support for configuring the path for storing monitoring file distribution
- Support for installing ludero integration

## v1.4.2 10/04/2026
### Fixed
- External libs are now included in the ghcr image instead of having to be resolved during runtime to avoid customer firewall issues

## v1.4.1 19/03/2026
### Fixed
- Repo cleanup

## v1.4.0 19/03/2026
### Added
- Support for enabling System Monitor integration and entities without having to restart HA

### Fixed
- Improved error handling on API requests to avoid unexpected crashes

## v1.3.8 09/03/2026
### Fixed
- Hotfix for backup config settings that aren't present when values have never been true

## v1.3.7 09/03/2026
### Added
- Added endpoints to:
    - Get current backup configuration
    - Get current emergency key for (encrypted) remote storage
- Added detection for new backup emergency key to notify the server to fetch the new key

### Fixed
- Fixed an issue where new backup detection never completed succesfully causing infinte loops to "check" if new backup is available


## v1.3.6 16/02/2026
### Fixed
- Fixed older system monitor entities that use 'use_percent' instead of 'usage' not being recognized properly

## v1.3.5 16/02/2026
### Fixed
- Fixed enabling hapro header auth when the config line is present but disabled (# )

### Added
- Added support for older System Monitor entities that don't have the system_monitor_ prefix (this prefix has bene introduced in 2024.1)
- Added debug logging for the internal api's when debug logging is enabled in the addon config

## v1.3.4 12/02/2026
### Fixed
- Trusted rathole ip on caddy to prevent global ludero ip bans (it now bans forwarded ips of actual users instead of the rathole ip)

## v1.3.3 12/02/2026
### Fixed
- Fixed language stat override support

## v1.3.2 12/02/2026
### Added
- Improved JSON error parsing


## v1.3.1 12/02/2026
### Added
- Support for both swap and storage usage

### Fixed
- Better error handling for internal HA calls
- Better internal JSON response handling
- Fixed stats grabbing the first stat that includes a string, now uses regex to match the exact stat name (with support for _X suffixes for multiple instances of the same stat)
- Improved multi-language support for stats

## v1.3.0 11/02/2026
### UUID Changes
- Instead of using HA Core UUID (which was duplicated across devices due to backup restores and caused conflicts), the addon now generates and uses its own unique UUID for device identification. This resolves issues with multiple devices showing up as the same in the HaPro dashboard.
- If the config option is empty, it will generate a new UUID and use that. If there is an existing UUID, it will try to use that one with the api.

### Fixed
- The bun internal api didn't properly handle addon config settings.
- Everywhere where supervisor is called for template rendering, it now uses `| tojson` instead of JSON.parsing the result

## v1.2.2 04/02/2026
### Added
- Support for configurable Caddy port to resolve conflicts

### Fixed
- Revert support for non-AVX/AVX2 since that wasn't the issue, it's a tailscale conflict

## v1.2.1 04/02/2026
### Fixed
- Support for older non-AVX/AVX2 CPU support (some celeron devices had caddy issues)

## v1.2 04/02/2026
### Added
- Added option to enable debug logging for all services
- Added option to change api endpoint

### Fixed
- Fixed an issue where caddy wasn't using the env vars as intended

## v1.1 21/01/2026
### Ownership Transfer
- The ownership of the HaPro addon has been transferred to Ludero

### Fixes
- Fixed an issue where homeassistant would get corrupted on enabling systemmonitor statistics


## v1.0 17/01/2025
# File Distribution
- Added the system for file distribution

## v1.0-alpha13.2 - 09/01/2025
### Fixed
- Fixed blueprint
- Fixed restarting on OOM and reattaching to notifications on ha reboot

## v1.0-alpha13.1 - 08/01/2025
### Fixed
- Fixed multi language support voor statisttics
- Changed rathole ip to prevent connection refused

## v1.0-alpha13 - 07/01/2025
Notification system

### Added
- There now is an automation blueprint for ha notifications
- On the start of the addon, the addon will update the available automations based on the blueprint
- The internal api now starts a WS connection to the HA WebSocket API to listen for notifications and send them to the hapro server

## v1.0-alpha12 - 19/12/2024
HA User management

### Added
- The internal api now has endpoints to gather the existing auth accounts on the device

### Changed
- The auth-header has been updated

## v1.0-alpha11.5 - 16/12/2024

### Changed
- Improved the route handling in the internal api

## v1.0-alpha11.2 - 28/11/2024

### Changed
- The logs are improved and now use bashio for logging
- The rathole image is now maintained by bitfox-git to ensure the latest rathole version is always used

## v1.0-alpha11 - 26/11/2024

### Added
- There is now a development version of the addon available for testing against the development server

## v1.0-alpha10 - 19/11/2024

### Added
- Added backup restore endpoint
- Added backup restore status endpoint
- Added backup upload endpoint
- Improved rathole security

### Changed
- Renamed all device and update slugs to identifier

### Fixed
- The backup notifier now only starts tracking on .tar files
- Error on system monitor check (json parse)

## v1.0-alpha9.2 - 13/11/2024

### Fixed
- The addon now properly handles existing http configurations in the configuration.yaml

## v1.0-alpha9.1 - 12/11/2024

### Added
- Backup delete endpoint

### Changed
- The internal api has now been restructured to be more modular and easier to maintain

## v1.0-alpha9 - 12/11/2024

### Added
- Backup system, the internal api has endpoints to list and download backups
- The addon notifies the server when a backup is created and the server will manage the external storage of the backups
- The logs now provide insight over the current addon version and the newest available version if applicable

### Fixed
- The updates now dont list unavailable updates anymore

## v1.0-alpha8 - 07/11/2024

### Fixed
- CRLF line endings have been replaced with LF line endings

## v1.0-alpha7 - 07/11/2024

### Added
- Readded the github flows

### Changed
- README has been updated and the naming is now HaPro everywhere
- The addon now uses the deployed image from the github registry

## v1.0-alpha6 - 06/11/2024

### Added
- The internal api now supports getting history of a specific statistic
- The internal api also supports enabling statistics

### Changed
- The info endpoint now returns the system monitor stats if available, otherwise it tries to use a fallback value from the supervisor

## v1.0-alpha5 - 04/11/2024

### Added
- The internal api now has the following endpoints for updates:
    - GET: updates: returns all available updates
    - POST: updates/{updateSlug}: installs the update with the given slug
    - POST: updates/{updateSlug}/skip: skips the update with the given slug
    - POST: updates/{updateSlug}/clear: clears the skipped update with the given slug

## v1.0-alpha4 - 28/10/2024

### Added
- The auth headers from the Traefik middleware are now used to skip the HA login page
- All traffic to the ha is now validated by the Traefik middleware
- Ip endpoint to internal api

## v1.0-alpha3 - 15/10/2024

### Added
- Bun has been added to the list of installed packages for the internal api
- Bun is now serving an internal api and Caddy is now reverse proxying to it
- The following endpoints have been implemented in the internal api:
    - ping: simple check to see if the api is reachable
    - info: returns general info about the ha

### Changed
- The used images are once again debian based, this is due to the fact that the alpine images are not compatible with bun (or deno)

## v1.0-alpha2 - 14/10/2024

### Added
- S6-overlay is now using v3 architecture for better dependency and service management
- Some functionalities have been readded from the previous state:
    - The http in configuration.yaml is now added automatically again
    - Some hardcoded vars have been replaced with requested vars from the hapro api or the supervisor (subdomain, internal ip, internal port, etc)
- The used addon images are no longer debian but alpine based (officially recommended by home assistant)

## v1.0-alpha1 - 26/09/2024

*A lot of functionality has been removed for this alpha from the previous state, most will be readded in the near future but in a better/cleaner format.*

### Added
- Rathole has been added including:
    - Automatically getting toml
    - Registering device (as pending) when device does not exist yet
    - Opening tunnel with HaPro server
- Caddy has been added including:
    - Dynamic Caddyfile via env vars
    - A reverse proxy to capture hapro api requests and pass the rest to home assistant
