# SOP: Install Agent HQ on a new machine

| | |
| --- | --- |
| **Purpose** | Install Agent HQ and serve it at `https://hub.goelagents.in` on a Windows, macOS or Linux machine |
| **Time** | About 10 minutes, most of it the first image build |
| **Result** | Agent HQ running 24x7 in Docker, reachable at `https://hub.goelagents.in` with a valid padlock |
| **Scope** | One machine. The name resolves only on the machine where the SOP is run (see section 7 to publish it) |
| **Admin rights** | Not required on Windows. With admin you get admin mode, without it no-admin mode (section 2) |

## 1. Prerequisites

| Item | Windows | macOS / Linux |
| --- | --- | --- |
| Docker | Docker Desktop, running | Docker Desktop, or Docker Engine + compose plugin |
| Admin rights | Optional: one UAC prompt for admin mode; without it the script uses no-admin mode | `sudo` |
| Browser (no-admin mode) | Microsoft Edge (built into Windows) or Google Chrome | n/a |
| Free port | 443 on 127.0.0.1 | 443 on 127.0.0.1 |
| Free memory | About 1 GB for the containers | Same |
| Project folder | Copy of this folder (git clone, zip or file share) | Same |
| OpenRouter key | From openrouter.ai/keys, entered in the app, never in files or chat | Same |

Do not copy `.env` or `gateway/local-root-ca.crt` from another machine. The setup script creates both for the new machine.

## 2. Install

**Windows**: open PowerShell in the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

**macOS / Linux**: open a terminal in the project folder:

```bash
./setup.sh
```

### Two modes on Windows

The script checks your rights and picks the mode on its own:

| | Admin mode | No-admin mode |
| --- | --- | --- |
| When | You are an administrator and approve the UAC prompt | Standard user, UAC prompt cancelled, or `-Mode User` |
| Name lookup | Hosts file: `hub.goelagents.in` → 127.0.0.1 | The **Agent HQ** app window maps the name itself (Edge/Chrome `--host-resolver-rules`) |
| Certificate | Trusted machine-wide | Trusted in your own certificate store; Windows asks you to click **Yes** once |
| How you open it | `https://hub.goelagents.in` in any browser | The **Agent HQ** shortcut on the Desktop or in the Start menu (opens its own window at `https://hub.goelagents.in`) |
| curl, scripts, other browsers | `https://hub.goelagents.in` | `http://127.0.0.1:<HQ_PORT>` |

To force a mode, add `-Mode User` (never asks for admin) or `-Mode Admin` (fails instead of falling back).

The script does the following, stopping with a clear message if a step fails:

1. Checks that Docker is installed and running, and that port 443 is free.
2. Creates `.env` from `.env.example` if it is missing.
3. Builds and starts the app (`agent-hq`) and the HTTPS gateway (`agent-hq-gateway`).
4. Waits for the health check.
5. Exports the gateway's root certificate authority. Each machine gets its own, created on first start.
6. Checks admin rights. If you can get them, it asks once (UAC) to add the hosts entry and trust the authority machine-wide. If you can't, or you cancel the prompt, it trusts the authority for your account only and creates the **Agent HQ** shortcut.
7. Opens `/overview`, `/agents` and `/api/health` over HTTPS and expects 200 with a valid certificate. In no-admin mode it then opens the Agent HQ window.

The script is safe to run again at any time. It skips what is already in place, so running it again also repairs a broken setup.

## 3. First-time configuration

1. Admin mode: restart the browser so it picks up the new certificate authority, then open `https://hub.goelagents.in`. No-admin mode: open **Agent HQ** from the Start menu or Desktop.
2. You should see `https://hub.goelagents.in` with a padlock and no warning.
3. Go to **Settings → OpenRouter**, paste the API key and save. The key is stored in the app database volume and is shown only masked.
4. Optional, before anyone else can reach the machine: set `HQ_TOKEN` in `.env` to a long random value, then run the setup again.

## 4. Verification checklist

- [ ] `https://hub.goelagents.in` (admin mode) or the Agent HQ window (no-admin mode) shows the Overview page with a padlock.
- [ ] Clicking **Agents** changes the address to `/agents`, with no `#`.
- [ ] Refreshing on `/agents/<name>` reloads the same page.
- [ ] The browser's back button returns to the previous page.
- [ ] **Settings** shows OpenRouter as connected after the key is saved.
- [ ] Running an agent completes, and the run opens at `/runs/<id>`.

## 5. Day-2 operations

| Task | Command (Windows shown; on macOS/Linux use `./setup.sh` with the same flags) |
| --- | --- |
| Update after new code | `powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Rebuild` |
| Status | `docker compose ps` |
| App logs | `docker logs -f agent-hq` |
| Gateway access log | `docker logs -f agent-hq-gateway` |
| Restart | `docker compose restart` |
| Back up data | `docker run --rm -v agent-hq_hq-data:/data -v ${PWD}:/backup alpine tar czf /backup/hq-data.tgz -C /data .` |
| Restore data (new machine) | Run setup first, then `docker compose stop hq`, then `docker run --rm -v agent-hq_hq-data:/data -v ${PWD}:/backup alpine sh -c "rm -rf /data/* && tar xzf /backup/hq-data.tgz -C /data"`, then `docker compose start hq` |
| Change the hostname | Set `HQ_DOMAIN=<name>` in `.env`, then run the setup again |
| Uninstall | `.\setup.ps1 -Uninstall` (deletes data) or `.\setup.ps1 -Uninstall -KeepData`. It removes both modes' changes; removing the hosts entry or machine-wide CA needs admin |
| Switch from no-admin to admin mode | Run the setup again as an administrator; the Agent HQ shortcut keeps working |

A backup contains agents, run history and the OpenRouter key. Store it like a secret.

## 6. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Docker is not running" | Docker Desktop is closed | Start Docker Desktop, wait for "Engine running", then run the setup again |
| "Docker is not reachable" without admin rights | Your account is not in the `docker-users` group | Ask IT to add you, then sign out and back in |
| No-admin mode: `hub.goelagents.in` fails in a normal browser tab | Expected: only the Agent HQ window maps the name | Use the Agent HQ shortcut, or `http://127.0.0.1:<HQ_PORT>` |
| No-admin mode: certificate warning in the Agent HQ window | The CA prompt was declined, or IT policy blocks personal root certificates | Run the setup again and choose Yes; if policy blocks it, click through the warning once |
| Agent HQ window opens a normal Edge page | Company policy blocks browser command-line options | Use `http://127.0.0.1:<HQ_PORT>`, or ask IT for the hosts entry (admin mode) |
| "Port 443 is already used by …" | Another web server, VPN client or IIS on 443 | Stop it, or change `127.0.0.1:443:443` to another port in `docker-compose.yml` and use `https://hub.goelagents.in:<port>` |
| Browser shows "Your connection is not private" | Browser was open during setup, or the CA was not trusted | Restart the browser. If it persists, run the setup again |
| Firefox warning only | Firefox uses its own certificate store | In Firefox, set `security.enterprise_roots.enabled` to `true` in `about:config` (Windows/macOS), or import `gateway/local-root-ca.crt` |
| `hub.goelagents.in` does not resolve | Hosts entry is missing, or a VPN overrides DNS | Run the setup again; try with the VPN off |
| Address shows `#/agents` | Old bookmark | It rewrites to `/agents` automatically; update the bookmark |
| 502 from the gateway | App container is down or restarting | `docker logs agent-hq`, then `docker compose up -d` |
| Windows `curl.exe` fails with exit 35 | Windows checks revocation and a local CA has no revocation list | Use `curl.exe --ssl-no-revoke`; browsers are not affected |
| The gateway volume was deleted | A new CA was created on start | Run the setup again: it removes the old CA and trusts the new one |

## 7. Publishing for real (optional)

The steps above make the name work only on the machine where they run. To serve `hub.goelagents.in` to other people:

1. Run Agent HQ on a server with a public IP address, and open ports 80 and 443 there.
2. In the DNS of goelagents.in, add an `A` record: `hub` → the server's IP address.
3. In `gateway/Caddyfile`, delete the `tls internal` and `auto_https disable_redirects` lines. Caddy then gets and renews a Let's Encrypt certificate by itself.
4. Change the gateway port mappings in `docker-compose.yml` to `"80:80"` and `"443:443"`, so the server listens on its public address.
5. Set `HQ_TOKEN` in `.env`. It is required once the app is reachable from outside.
6. Skip the hosts and certificate steps: real DNS and a public certificate replace them.

## 8. What the setup changes on a machine

| Change | Where | Removed by |
| --- | --- | --- |
| Containers `agent-hq`, `agent-hq-gateway` and volumes `hq-data`, `gateway-data`, `gateway-config` | Docker | `-Uninstall` |
| Line `127.0.0.1 hub.goelagents.in  # Agent HQ gateway` (admin mode) | Hosts file | `-Uninstall` |
| Trusted root "Caddy Local Authority" (this machine's own, private key stays in the gateway volume) | Admin mode: Local Machine → Trusted Root. No-admin mode: Current User → Trusted Root. macOS: System keychain; Linux: system CA store | `-Uninstall` |
| **Agent HQ** shortcut on the Desktop and in the Start menu, browser profile in `%LOCALAPPDATA%\AgentHQ` (no-admin mode) | Your user profile | `-Uninstall` |
| `.env`, `gateway/local-root-ca.crt` | Project folder | Delete by hand |
