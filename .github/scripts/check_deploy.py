"""Validate a named Cloudflare target before any remote changes."""

import argparse
import json
import re
import sys
import tomllib
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

DNS_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*")
BUCKET_NAME = re.compile(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]")
WORKERS_DEV_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def target_origin(api, web, environment):
    if environment == "workers-dev":
        return standalone_origin(api, web)
    configs = {app: document["env"][environment] for app, document in (("api", api), ("web", web))}
    other = "production" if environment == "staging" else "staging"
    settings = configs["api"]["vars"]
    origin = settings["PUBLIC_ORIGIN"]
    url = urlsplit(origin)
    if not url.hostname or origin != f"https://{url.hostname}" or not DNS_NAME.fullmatch(url.hostname):
        raise ValueError(f"Configure a bare HTTPS hostname for {environment} PUBLIC_ORIGIN")
    other_api = api["env"][other]
    if origin == other_api["vars"]["PUBLIC_ORIGIN"]:
        raise ValueError("Staging and production must have different public origins")
    for app, config in configs.items():
        pattern = url.hostname + ("/api/*" if app == "api" else "/*")
        routes = config.get("routes", [])
        if len(routes) != 1 or not isinstance(routes[0], dict) or routes[0].get("pattern") != pattern:
            raise ValueError(f"Configure the exact {environment} {app} route: {pattern}")
        if config.get("workers_dev") is not False or config.get("preview_urls") is not False:
            raise ValueError(f"Disable workers_dev and preview_urls on the {environment} {app} Worker")
    worker_names = {document["env"][target]["name"] for document in (api, web) for target in (environment, other)}
    if len(worker_names) != 4:
        raise ValueError("Both web and API Workers must have distinct names in each environment")

    check_settings(settings, environment)
    suffix = "staging" if environment == "staging" else "prod"
    check_bindings(configs["api"], f"qp-{suffix}", [other_api])
    return origin


def standalone_origin(api, web):
    config = api["env"]["workers-dev"]
    settings = config["vars"]
    origin = settings["PUBLIC_ORIGIN"]
    name = config["name"]
    match = re.fullmatch(r"https://([a-z0-9-]+)\.([a-z0-9-]+)\.workers\.dev", origin)
    if not match or match[1] != name or not all(WORKERS_DEV_NAME.fullmatch(label) and len(label) <= 63 for label in match.groups()):
        raise ValueError("Set PUBLIC_ORIGIN to https://<Worker name>.<account subdomain>.workers.dev")
    split_targets = [document["env"][env] for document in (api, web) for env in ("staging", "production")]
    if name in {target["name"] for target in split_targets}:
        raise ValueError("The workers.dev Worker must have a distinct name")
    if config.get("workers_dev") is not True or config.get("preview_urls") is not False or config.get("routes"):
        raise ValueError("Enable workers_dev, disable preview_urls and do not set custom routes")
    if config.get("assets") != {
        "directory": "../web/dist",
        "not_found_handling": "single-page-application",
        "run_worker_first": ["/api", "/api/*"],
    }:
        raise ValueError("Serve the SPA and API on the same workers.dev Worker")
    if not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", settings.get("ADMIN_EMAIL", "")):
        raise ValueError("Set ADMIN_EMAIL to the real administrator address")
    check_settings(settings, "production")
    check_bindings(config, "qp-workers-dev", split_targets)
    return origin


def check_settings(settings, app_env):
    if settings["APP_ENV"] != app_env or settings["PASSWORD_HASHING_ENABLED"] != "true":
        raise ValueError(f"Require APP_ENV={app_env} and PASSWORD_HASHING_ENABLED=true")
    if settings.get("COOKIE_SECURE", "true") != "true":
        raise ValueError("Do not disable secure cookies")
    if settings["MAIL_MODE"] != "smtp" or settings["SMTP_PORT"] != "465":
        raise ValueError("Require MAIL_MODE=smtp and SMTP_PORT=465")
    if settings.get("TURNSTILE_SITE_KEY", "").startswith("<"):
        raise ValueError("Replace the Turnstile site key placeholder or remove the setting")


def check_bindings(config, database_name, other_targets):
    databases = config.get("d1_databases", [])
    if len(databases) != 1 or databases[0]["binding"] != "DB" or databases[0]["database_name"] != database_name:
        raise ValueError(f"Bind {database_name} to DB")
    try:
        database_id = UUID(databases[0]["database_id"])
    except ValueError:
        raise ValueError(f"Set a valid D1 database ID for {database_name}") from None
    if not database_id.int or str(database_id) != databases[0]["database_id"].lower():
        raise ValueError(f"Set a canonical D1 database ID for {database_name}")
    if any(str(database_id) == d["database_id"].lower() for target in other_targets for d in target.get("d1_databases", [])):
        raise ValueError("Deployment targets must not share a D1 database")
    buckets = config.get("r2_buckets", [])
    if len(buckets) != 1 or buckets[0]["binding"] != "FILES" or not BUCKET_NAME.fullmatch(buckets[0]["bucket_name"]):
        raise ValueError("Bind a valid R2 bucket to FILES")
    if any(buckets[0]["bucket_name"] == b["bucket_name"] for target in other_targets for b in target.get("r2_buckets", [])):
        raise ValueError("Deployment targets must not share an R2 bucket")


def check_secrets(settings, secrets):
    missing = {"JWT_PRIVATE_KEY_CURRENT", "MAIL_SENDERS"} - secrets
    if missing:
        raise ValueError(f"Provision the required API Worker secrets: {', '.join(sorted(missing))}")
    if bool(settings.get("TURNSTILE_SITE_KEY")) != ("TURNSTILE_SECRET" in secrets):
        raise ValueError("Configure both Turnstile keys or leave both unset")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=("staging", "production", "workers-dev"))
    secrets = parser.add_mutually_exclusive_group()
    secrets.add_argument("--check-secrets", action="store_true", help="Validate the Wrangler secret-name list from stdin")
    secrets.add_argument("--secrets-file", type=Path, help="Validate secret presence in a private Wrangler JSON secrets file")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    try:
        api, web = (tomllib.loads((root / "apps" / app / "wrangler.toml").read_text(encoding="utf-8")) for app in ("api", "web"))
        origin = target_origin(api, web, args.environment)
        settings = api["env"][args.environment]["vars"]
        if args.check_secrets:
            check_secrets(settings, {secret["name"] for secret in json.load(sys.stdin)})
        elif args.secrets_file:
            values = json.loads(args.secrets_file.read_text(encoding="utf-8-sig"))
            if not isinstance(values, dict) or not all(isinstance(value, str) and value.strip() for value in values.values()):
                raise ValueError("Use a JSON object with nonempty string values for Worker secrets")
            check_secrets(settings, values.keys())
        else:
            print(origin)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise SystemExit(f"Cloudflare deployment preflight failed: {error}") from None


if __name__ == "__main__":
    main()
