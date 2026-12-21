#!/usr/bin/env bash
# ==============================================================================
# Automated Cloud Run Deployment Script for Univillage Admin Portal
# ==============================================================================
set -euo pipefail

TARGET="${1:-all}"
case "$TARGET" in
    all|backend|frontend) ;;
    *) echo "Expected all, backend, or frontend." >&2; exit 2 ;;
esac
PROJECT_ID="univillage-503009"
REGION="us-central1"
BACKEND_SERVICE="univillage-admin-backend"
FRONTEND_SERVICE="univillage-admin-frontend"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo ""
echo "========================================================"
echo "  Univillage Cloud Run Deployment"
echo "  Target: $TARGET | Project: $PROJECT_ID | Region: $REGION"
echo "========================================================"
echo ""

# 1. Check gcloud CLI
if ! command -v gcloud &> /dev/null; then
    echo "[ERROR] gcloud CLI is not installed or not in PATH."
    exit 1
fi

echo "[INFO] Active gcloud account: $(gcloud config get-value account 2>/dev/null)"

BACKEND_URL=$(gcloud run services describe "$BACKEND_SERVICE" --region "$REGION" --project "$PROJECT_ID" --format 'value(status.url)')
FRONTEND_URL=$(gcloud run services describe "$FRONTEND_SERVICE" --region "$REGION" --project "$PROJECT_ID" --format 'value(status.url)')
[[ -n "$BACKEND_URL" && -n "$FRONTEND_URL" ]]

# 2. Deploy Backend
if [ "$TARGET" = "all" ] || [ "$TARGET" = "backend" ]; then
    echo ""
    echo "--- Deploying Backend: $BACKEND_SERVICE ---"
    COUPON_SECRET="membership-coupon-encryption-key"
    if ! SECRET_STATE="$(gcloud secrets versions describe 1 --secret "$COUPON_SECRET" --project "$PROJECT_ID" --format 'value(state)')" || [ "$SECRET_STATE" != "ENABLED" ]; then
        echo "Production requires enabled version 1 of Secret Manager secret $COUPON_SECRET." >&2
        exit 1
    fi
    ASSISTED_SECRET="assisted-internal-secret"
    if ! SECRET_STATE="$(gcloud secrets versions describe 1 --secret "$ASSISTED_SECRET" --project "$PROJECT_ID" --format 'value(state)')" || [ "$SECRET_STATE" != "ENABLED" ]; then
        echo "Production requires enabled version 1 of Secret Manager secret $ASSISTED_SECRET." >&2
        exit 1
    fi
    cd "$SCRIPT_DIR/server"
    flags_file=$(mktemp)
    trap 'rm -f -- "$flags_file"' RETURN
    node ./scripts/cloudRunEnv.js production --frontend-url "$FRONTEND_URL" > "$flags_file"
    gcloud run deploy "$BACKEND_SERVICE" \
        --source . \
        --region "$REGION" \
        --project "$PROJECT_ID" \
        --clear-base-image \
        --flags-file="$flags_file" \
        --update-secrets "MEMBERSHIP_COUPON_ENCRYPTION_KEY=$COUPON_SECRET:1,ASSISTED_INTERNAL_SECRET=$ASSISTED_SECRET:1" \
        --quiet

    [[ "$BACKEND_URL" == "$(gcloud run services describe "$BACKEND_SERVICE" --region "$REGION" --project "$PROJECT_ID" --format 'value(status.url)')" ]]
    echo "[SUCCESS] Backend deployed at: $BACKEND_URL"
    cd "$SCRIPT_DIR"
fi

# 3. Deploy Frontend
if [ "$TARGET" = "all" ] || [ "$TARGET" = "frontend" ]; then
    echo ""
    echo "--- Deploying Frontend: $FRONTEND_SERVICE ---"
    staging_dir=$(mktemp -d)
    trap 'rm -rf -- "$staging_dir"' EXIT
    VITE_BACKEND_URL="$BACKEND_URL" npm --prefix "$SCRIPT_DIR/client" run build:production -- --outDir "$staging_dir/dist"
    cp "$SCRIPT_DIR/client/nginx.conf" "$SCRIPT_DIR/client/Dockerfile.release" "$staging_dir/"
    mv "$staging_dir/Dockerfile.release" "$staging_dir/Dockerfile"
    gcloud run deploy "$FRONTEND_SERVICE" \
        --source "$staging_dir" \
        --region "$REGION" \
        --project "$PROJECT_ID" \
        --clear-base-image \
        --quiet

    [[ "$FRONTEND_URL" == "$(gcloud run services describe "$FRONTEND_SERVICE" --region "$REGION" --project "$PROJECT_ID" --format 'value(status.url)')" ]]
    echo "[SUCCESS] Frontend deployed at: $FRONTEND_URL"
    cd "$SCRIPT_DIR"
fi

echo ""
echo "========================================================"
echo "  Deployment Summary"
echo "========================================================"
[ -n "$BACKEND_URL" ] && echo "  Backend Service  : $BACKEND_URL"
[ -n "$FRONTEND_URL" ] && echo "  Frontend Service : $FRONTEND_URL"
echo "========================================================"
echo ""
