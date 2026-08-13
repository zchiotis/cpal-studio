#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="cpal-studio"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
TEMPLATE_PATH="${SCRIPT_DIR}/${SERVICE_NAME}.service.template"
PYTHON_PATH="${PROJECT_DIR}/.venv/bin/python"
SERVER_PATH="${PROJECT_DIR}/server.py"
CPAL_HOST="${CPAL_SERVICE_HOST:-0.0.0.0}"
CPAL_PORT="${CPAL_SERVICE_PORT:-58473}"
RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_GROUP="$(id -gn "${RUN_USER}")"
UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"

if [[ ! -x "${PYTHON_PATH}" ]]; then
  echo "Missing virtual environment: ${PYTHON_PATH}" >&2
  echo "Create .venv and install requirements before installing the service." >&2
  exit 1
fi

if [[ ! -f "${SERVER_PATH}" || ! -f "${TEMPLATE_PATH}" ]]; then
  echo "The CPAL server or systemd template is missing." >&2
  exit 1
fi

if [[ "${PROJECT_DIR}" =~ [[:space:]] ]]; then
  echo "The systemd installer does not support whitespace in the repository path: ${PROJECT_DIR}" >&2
  exit 1
fi

if [[ ! "${CPAL_PORT}" =~ ^[0-9]+$ ]] || (( CPAL_PORT < 1 || CPAL_PORT > 65535 )); then
  echo "Invalid CPAL_SERVICE_PORT: ${CPAL_PORT}" >&2
  exit 1
fi

escape_replacement() {
  printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'
}

temporary_unit="$(mktemp)"
trap 'rm -f "${temporary_unit}"' EXIT

sed \
  -e "s|@RUN_USER@|$(escape_replacement "${RUN_USER}")|g" \
  -e "s|@RUN_GROUP@|$(escape_replacement "${RUN_GROUP}")|g" \
  -e "s|@PROJECT_DIR@|$(escape_replacement "${PROJECT_DIR}")|g" \
  -e "s|@CPAL_HOST@|$(escape_replacement "${CPAL_HOST}")|g" \
  -e "s|@CPAL_PORT@|$(escape_replacement "${CPAL_PORT}")|g" \
  -e "s|@PYTHON_PATH@|$(escape_replacement "${PYTHON_PATH}")|g" \
  -e "s|@SERVER_PATH@|$(escape_replacement "${SERVER_PATH}")|g" \
  "${TEMPLATE_PATH}" > "${temporary_unit}"

sudo install -m 0644 "${temporary_unit}" "${UNIT_PATH}"
sudo systemctl daemon-reload
sudo systemd-analyze verify "${UNIT_PATH}"
sudo systemctl enable --now "${SERVICE_NAME}.service"
sudo systemctl --no-pager --full status "${SERVICE_NAME}.service"
