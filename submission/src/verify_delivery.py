#!/usr/bin/env python3
"""Offline delivery checks for the bundled two-plugin collaboration package.

The checks are intentionally credential-free and network-free. They verify the
plugin archives and unpacked trees, the sanitized real-use projection, the
fixture-only collaboration demo, and the absence of common personal/credential
patterns from reviewer-facing text files.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]

CHECKS = []


def check(check_id, ok, detail):
    CHECKS.append({"id": check_id, "ok": bool(ok), "detail": str(detail)})


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def tar_members(archive):
    with tarfile.open(archive, "r:gz") as handle:
        files = {}
        for member in handle.getmembers():
            if not member.isfile():
                continue
            name = member.name
            if name.startswith("package/"):
                name = name[len("package/"):]
            files[name] = member
    return files


def tar_file_bytes(archive, member_name):
    with tarfile.open(archive, "r:gz") as handle:
        for member in handle.getmembers():
            if member.isfile() and member.name == "package/" + member_name:
                return handle.extractfile(member).read()
    return None


def verify_plugin_archive(plugin_name, archive, unpacked, expected_version, required_prefixes):
    exists = archive.is_file() and unpacked.is_dir()
    check(plugin_name + ".archive", exists, "%s + %s" % (archive.name, unpacked.name))
    if not exists:
        return None
    members = tar_members(archive)
    check(plugin_name + ".file_count", len(members) > 20, "%d files in archive" % len(members))
    check(plugin_name + ".lib_present", any(name.startswith("lib/") for name in members), "lib/ shipped")
    package = json.loads(tar_file_bytes(archive, "package.json") or b"{}")
    check(plugin_name + ".version", package.get("version") == expected_version,
          "%s == %s" % (package.get("version"), expected_version))
    for prefix in required_prefixes:
        check(plugin_name + ".has_" + prefix.replace("/", "_"), any(name.startswith(prefix) for name in members),
              prefix + " present")
    mismatches = []
    for name, member in members.items():
        target = unpacked / name
        if not target.is_file():
            mismatches.append(name + " missing")
            continue
        if sha256(target) != hashlib.sha256(tar_file_bytes(archive, name)).hexdigest():
            mismatches.append(name + " differs")
    check(plugin_name + ".unpacked_matches_archive", not mismatches,
          "%d files identical" % len(members) if not mismatches else "; ".join(mismatches[:5]))
    return members


def verify_integrity_manifest():
    path = ROOT / "docs/validation/plugin-integrity.json"
    if not path.is_file():
        check("integrity.manifest", False, "docs/validation/plugin-integrity.json missing")
        return
    manifest = read_json(path)
    mismatches = []
    for item in manifest.get("files", []):
        target = ROOT / "plugin" / item["plugin"] / item["path"]
        if not target.is_file() or sha256(target) != item["sha256"]:
            mismatches.append(item["plugin"] + "/" + item["path"])
    check("integrity.manifest", not mismatches,
          "%d recorded files match" % len(manifest.get("files", [])) if not mismatches else "mismatch: " + ", ".join(mismatches[:5]))


def verify_readme():
    text = (ROOT / "README.md").read_text(encoding="utf-8")
    required = [
        "0.2.2-rc.5", "24.16.0", "dsh-email", "dsh-lab-scholar-collab",
        "本地目录", "安装", "脱敏", "真实", "Email", "搜索", "分析",
    ]
    missing = [needle for needle in required if needle not in text]
    check("readme.required_terms", not missing, "missing: " + ", ".join(missing) if missing else "ok")
    check("readme.has_privacy_boundary", "不包含" in text and "个人信息" in text, "privacy section present")
    check("readme.has_install_order", "先安装" in text or "第一步" in text, "installation order present")


def verify_real_use():
    path = ROOT / "real-use/scholar-pipeline.sanitized.json"
    if not path.is_file():
        check("real_use.exists", False, "missing scholar-pipeline.sanitized.json")
        return None
    payload = read_json(path)
    pipeline = payload.get("pipeline", {})
    papers = payload.get("papers", [])
    check("real_use.fixture_false", payload.get("fixture") is False, "fixture=false")
    check("real_use.papers_count", pipeline.get("papers") == 7 and len(papers) == 7,
          "papers=%s listed=%d" % (pipeline.get("papers"), len(papers)))
    check("real_use.analysis_counts", pipeline.get("analysisStatusCounts", {}).get("done") == 6
          and pipeline.get("analysisStatusCounts", {}).get("failed") == 1,
          "done=6 failed=1")
    check("real_use.evidence_scope", pipeline.get("evidenceScopeCounts", {}) == {"abstract": 7},
          "abstract=7")
    check("real_use.filter_events", pipeline.get("filterEvents") == 74
          and sum(pipeline.get("filterStatusCounts", {}).values()) == 74, "74 filter events")
    check("real_use.inserted", pipeline.get("papersInserted") == 7, "7 inserted")
    team = payload.get("teamSpace", {})
    check("real_use.team_collaboration", team.get("members") == 2
          and team.get("sharedPapers") == 1 and team.get("annotations") == 1
          and team.get("claimedBySecondMember") is True,
          "team members=2 shared=1 annotations=1 claimed_by_second=true")
    check("real_use.real_collaborator", payload.get("realCollaborators") == 1,
          "real collaborators=1")
    forbidden_keys = {"abstract", "analysis", "analysisSessionId", "paperUid", "id", "authors",
                      "mailAccount", "highWaterAfter", "recentMessageIds", "memberId", "displayName"}
    found = []
    for row in papers:
        for key in row:
            if key in forbidden_keys:
                found.append(key)
    check("real_use.no_free_text_fields", not found, "no forbidden paper fields" if not found else ", ".join(sorted(set(found))))
    raw = path.read_text(encoding="utf-8")
    check("real_use.no_session_ids", "analysisSessionId" not in raw and "paperUid" not in raw, "no session/UID fields")
    return payload


def verify_collaboration():
    path = ROOT / "collaboration/sandbox-collaboration-demo.json"
    if not path.is_file():
        check("collab.exists", False, "missing sandbox-collaboration-demo.json")
        return
    demo = read_json(path)
    check("collab.fixture", demo.get("fixture") is True, "fixture=true")
    check("collab.notice", "虚构" in demo.get("notice", ""), "fictional notice present")
    check("collab.papers", len(demo.get("papers", [])) == 6, "6 demo papers")
    check("collab.claims", demo.get("claimCount", 0) == 2, "2 demo claims")
    check("collab.annotations", demo.get("annotationCount", 0) == 9, "9 demo annotations")
    text = (ROOT / "collaboration/README.md").read_text(encoding="utf-8")
    check("collab.status_disclosed", "2 位成员" in text, "two-member collaboration status disclosed")


def verify_privacy():
    skip_dirs = {
        "plugin/dsh-email/lib", "plugin/dsh-lab-scholar-collab/lib",
        "plugin/dsh-lab-scholar-collab/templates", "plugin/dsh-email/assets",
        ".git", "node_modules",
    }
    patterns = [
        ("absolute_user_path", re.compile(r"/Users/[A-Za-z0-9._-]+")),
        ("live_agent_token", re.compile(r"asp_[A-Za-z0-9_-]{12,}")),
        ("bearer_jwt", re.compile(r"Bearer\s+eyJ[A-Za-z0-9_.-]{20,}")),
        ("supabase_secret", re.compile(r"sb_publishable_[A-Za-z0-9_-]{10,}")),
        ("real_supabase_url", re.compile(r"https://[a-z0-9]{15,}\.supabase\.co")),
        ("private_key", re.compile(r"BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY")),
    ]
    hits = []
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(ROOT).as_posix()
        if any(relative == item or relative.startswith(item + "/") for item in skip_dirs):
            continue
        if path.suffix.lower() in {".tgz", ".png", ".jpg", ".webp", ".gif", ".zip"}:
            continue
        if path.stat().st_size > 2_000_000:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for label, pattern in patterns:
            if pattern.search(text):
                hits.append(relative + ":" + label)
    check("privacy.no_personal_or_secret_patterns", not hits,
          "clean" if not hits else "; ".join(sorted(set(hits))[:8]))
    check("privacy.no_local_config", not any(
        (ROOT / "plugin").rglob("cloud_config.local.json")), "no local Supabase config")
    check("privacy.no_dotenv", not any((ROOT / "plugin").rglob(".env*")), "no env files")


def verify_samples():
    sample = ROOT / "samples/scholar-paper-import.md"
    check("sample.manual_import", sample.is_file() and "Attention Is All You Need" in sample.read_text(encoding="utf-8"),
          "Attention sample present")
    fixtures = [ROOT / "samples/sandbox/personal.json", ROOT / "samples/sandbox/team.json"]
    check("sample.sandbox_fixtures", all(path.is_file() for path in fixtures), "sandbox fixtures present")
    for path in fixtures:
        payload = read_json(path)
        raw = json.dumps(payload, ensure_ascii=False)
        check("sample.fixture_marker." + path.stem, "fixture" in raw.lower() or "虚构" in raw, "fixture marker")


def write_overview(payload):
    pipeline = payload["pipeline"]
    statuses = pipeline["filterStatusCounts"]
    total = max(1, pipeline["filterEvents"])
    bars = [
        ("kept", statuses.get("kept", 0), "#10B981"),
        ("dropped", statuses.get("dropped", 0), "#64748B"),
        ("error", statuses.get("error", 0), "#EF4444"),
    ]
    width, height = 960, 560
    parts = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="560" viewBox="0 0 960 560" role="img" aria-labelledby="title">',
        "<title id=\"title\">Real Scholar batch overview</title>",
        '<rect width="960" height="560" fill="#F8FAFC"/>',
        '<rect x="24" y="24" width="912" height="512" rx="18" fill="#FFFFFF" stroke="#E2E8F0"/>',
        '<text x="56" y="78" font-family="Segoe UI, PingFang SC, sans-serif" font-size="24" font-weight="700" fill="#0F172A">真实 Scholar 批次 · 脱敏使用概览</text>',
        '<text x="56" y="106" font-family="Segoe UI, PingFang SC, sans-serif" font-size="13" fill="#64748B">dsh-lab-scholar-collab + dsh-email · single-user evidence, no second real member</text>',
    ]
    cards = [
        ("入库文献", str(pipeline["papers"]), "#2563EB"),
        ("过滤事件", str(pipeline["filterEvents"]), "#4F46E5"),
        ("分析完成", "%d / %d" % (pipeline["analysisStatusCounts"].get("done", 0), pipeline["papers"]), "#10B981"),
        ("自动发现作者", str(pipeline["autoDiscoveredAuthors"]), "#F59E0B"),
    ]
    for index, (label, value, color) in enumerate(cards):
        x = 56 + index * 220
        parts.append('<rect x="%d" y="132" width="200" height="96" rx="14" fill="#F8FAFC" stroke="#E2E8F0"/>' % x)
        parts.append('<text x="%d" y="182" font-family="Segoe UI, PingFang SC, sans-serif" font-size="34" font-weight="700" fill="%s">%s</text>' % (x + 18, color, value))
        parts.append('<text x="%d" y="208" font-family="Segoe UI, PingFang SC, sans-serif" font-size="13" fill="#475569">%s</text>' % (x + 18, label))
    parts.append('<text x="56" y="282" font-family="Segoe UI, PingFang SC, sans-serif" font-size="15" font-weight="700" fill="#0F172A">74 条过滤日志的最终状态</text>')
    for index, (label, value, color) in enumerate(bars):
        y = 310 + index * 54
        bar = max(4, int(560 * value / total))
        parts.append('<text x="56" y="%d" font-family="Segoe UI, PingFang SC, sans-serif" font-size="13" fill="#334155">%s</text>' % (y + 14, label))
        parts.append('<rect x="150" y="%d" width="%d" height="20" rx="8" fill="%s"/>' % (y, bar, color))
        parts.append('<text x="%d" y="%d" font-family="Segoe UI, PingFang SC, sans-serif" font-size="13" fill="#334155">%d</text>' % (150 + bar + 12, y + 14, value))
    parts.append('<text x="56" y="500" font-family="Segoe UI, PingFang SC, sans-serif" font-size="12" fill="#64748B">Evidence scope: abstract=7 · team space members=1 · sandbox collaboration demo is fictional</text>')
    parts.append('<text x="56" y="522" font-family="Segoe UI, PingFang SC, sans-serif" font-size="12" fill="#94A3B8">Generated from real-use/scholar-pipeline.sanitized.json; not a paper reproduction figure.</text>')
    parts.append("</svg>")
    target = ROOT / "results/actual-use-overview.svg"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(parts) + "\n", encoding="utf-8")
    return target


def main():
    email_archive = ROOT / "plugin/dsh-email-1.0.1-scholar.4.tgz"
    collab_archive = ROOT / "plugin/dsh-lab-scholar-collab-0.1.1.tgz"
    verify_plugin_archive("email", email_archive, ROOT / "plugin/dsh-email", "1.0.1-scholar.4",
                          ["lib/index.js", "lib/client.js", "cordis.patch.yml", "README.md"])
    verify_plugin_archive("collab", collab_archive, ROOT / "plugin/dsh-lab-scholar-collab", "0.1.1",
                          ["lib/index.js", "lib/client.js", "supabase/schema.sql", "cordis.patch.yml"])
    verify_integrity_manifest()
    verify_readme()
    payload = verify_real_use()
    verify_collaboration()
    verify_privacy()
    verify_samples()

    summary_path = ROOT / "results/verification-summary.json"
    if payload is not None:
        overview = write_overview(payload)
        check("overview.svg", overview.is_file() and overview.stat().st_size > 500, "actual-use-overview.svg")
    else:
        check("overview.svg", False, "no real-use payload")

    failed = [item for item in CHECKS if not item["ok"]]
    summary = {
        "schema": "lab-scholar-collab-verification/v1",
        "generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat().replace("+00:00", "Z"),
        "total": len(CHECKS),
        "passed": len(CHECKS) - len(failed),
        "failed": len(failed),
        "pass": not failed,
        "checks": CHECKS,
        "metrics": {
            "packagedPlugins": 2,
            "pluginArchives": 2,
            "realPapers": 7,
            "filterEvents": 74,
            "teamMembers": 2,
            "sharedPapers": 1,
            "claims": 1,
            "annotations": 1,
            "realCollaborators": 1,
        },
    }
    summary_path.parent.mkdir(parents=True, exist_ok=True)
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for item in CHECKS:
        print(("PASS " if item["ok"] else "FAIL ") + item["id"] + ": " + item["detail"])
    if failed:
        print("FAIL: %d of %d checks failed" % (len(failed), len(CHECKS)))
        return 1
    print("PASS: all %d delivery checks passed" % len(CHECKS))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
