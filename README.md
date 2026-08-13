# CPAL Studio

CPAL Studio is a host-backed palletizing and robot-cell configuration environment. It includes recipe editing, pallet pattern generation, modular payload types, gripper configuration and analysis, Kawasaki Telnet package delivery, and Siemens OPC UA payload delivery.

## Architecture

- `app.js`, `index.html`, `styles.css`: browser UI and visualization layer.
- `host-api.js`: the only browser-to-host API adapter.
- `host_services/pattern_engines/`: modular pallet pattern engines.
- `host_services/recipe_planning/`: host-side recipe and cycle planning.
- `host_services/grippers/` and `host_services/gripper_analysis/`: modular gripper families, catalog, semantics, transfer physics and GLB analysis.
- `grippers/*.asset.json`: one data-driven descriptor per GLB gripper asset.
- `host_services/robot_postprocessors/`: robot-specific package generators.
- `host_services/plc_postprocessors/`: PLC-specific package generators.
- `host_services/label_engines/`: pallet metadata and label payload engines.
- `product-types/`: modular browser renderers and product payload definitions.
- `server.py`: HTTP/API transport plus Kawasaki Telnet and OPC UA communication.

## Local Setup

Requires Python 3.10 or newer.

### Debian / Ubuntu

Do not install the project dependencies with `sudo pip`. Create an isolated virtual environment instead:

```bash
sudo apt update
sudo apt install -y python3 python3-venv
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
cp -n settings.example.json settings.json
python server.py
```

The `py` command is the Windows Python launcher and is not available on Linux.

### Windows

```powershell
py -3 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -c "from pathlib import Path; Path('settings.json').write_text(Path('settings.example.json').read_text()) if not Path('settings.json').exists() else None"
.venv\Scripts\python server.py
```

Open `http://127.0.0.1:58473`.

The server binds to localhost by default. To expose it deliberately on a trusted network, use the appropriate command for the host operating system.

Debian / Ubuntu:

```bash
CPAL_HOST=0.0.0.0 CPAL_PORT=58473 .venv/bin/python server.py
```

Windows PowerShell:

```powershell
$env:CPAL_HOST = "0.0.0.0"
$env:CPAL_PORT = "58473"
.venv\Scripts\python server.py
```

Then open `http://<server-ip>:58473` from another computer on the trusted network.

### Debian systemd service

After the virtual environment and dependencies have been installed, install CPAL Studio as a boot service from the repository root:

```bash
./deploy/systemd/install.sh
```

The installer detects the repository path and current user, installs `cpal-studio.service`, starts it immediately, and enables it at boot. It binds to `0.0.0.0:58473` by default.

Useful service commands:

```bash
sudo systemctl status cpal-studio
sudo systemctl restart cpal-studio
sudo journalctl -u cpal-studio -f
```

To install with a different bind address or port:

```bash
CPAL_SERVICE_HOST=127.0.0.1 CPAL_SERVICE_PORT=58473 ./deploy/systemd/install.sh
```

## Runtime Data

`settings.json`, `recipes.json`, and `recipes/*.json` are intentionally ignored by Git because they can contain controller addresses, user data and production recipes. Copy `settings.example.json` to `settings.json` for a clean local baseline; the application also creates runtime data as needed.

## Coordinate Contract

Cell resource frames use robot-base coordinates in `name,x,y,z,rx,ry,rz` format. Recipe `pickPose` and `placePose` values are always local offsets and never include the selected frame coordinates. Robot post-processors compose each target exactly once as `target = frame + localPose`, allowing one recipe to run unchanged against multiple pallet frames.

## Security Status

The current UI login is an operator workflow gate, not a hardened server authentication system. Keep the host bound to localhost or behind an authenticated reverse proxy/VPN. Do not expose port 58473 directly to an untrusted network. Changing the port reduces accidental conflicts but does not provide access control. Robot and PLC writes should remain disabled until endpoints and generated packages have been validated offline.
