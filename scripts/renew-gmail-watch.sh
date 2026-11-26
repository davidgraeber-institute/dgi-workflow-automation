#!/usr/bin/env bash
# Renews Gmail push notification watch via the whisper-app container.
# Run as a cron job every 6 days:
#   0 9 */6 * * /srv/whisper/scripts/renew-gmail-watch.sh >> /srv/whisper/data/cron.log 2>&1
set -euo pipefail

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Renewing Gmail watch..."
docker exec whisper-app node -e "
  require('dotenv').config();
  const gmail = require('./src/dgi/gmail');
  gmail.renewWatch()
    .then(() => { console.log('Gmail watch renewed OK'); process.exit(0); })
    .catch(e => { console.error('Gmail watch renewal failed:', e.message); process.exit(1); });
"
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Done"
