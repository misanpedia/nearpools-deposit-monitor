# NEAR Pools deposit monitor

This repository only runs a scheduled GitHub Actions workflow every 5 minutes. It calls the public throttle-protected endpoint:

`POST https://www.nearpools.com/api/v1/public/contracts/deposits/tick`

The endpoint scans finalized NEAR transfers to the Main Wallet Treasury, activates matching staking contracts, and is idempotent and throttled to once per 30 seconds. It holds no keys and never signs. No secrets are stored in this repository.
