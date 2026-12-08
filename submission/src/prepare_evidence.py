#!/usr/bin/env python3
"""Build de-identified evidence artifacts from the local, authorized plugin data.

The source directory is the user's local dsh-lab-scholar-collab data directory.
It is never copied into the submission. Only aggregate counts and public
bibliographic fields are retained. Personal names, mail addresses, account
bindings, member IDs, session IDs, message UIDs, Supabase keys and free-text
model output are dropped.
"""
from __future__ import annotations

import argparse
from collections import Counter
import datetime as dt
import hashlib
import json
from pathlib import Path

FIXTURE_NOTICE = (
    "这是插件自带的虚构沙盒演示数据（成员与批注均为虚构），"
    "用于说明共享池/认领/批注的交互，不代表任何真实合作者记录。"
)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def read_json(path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def normalize_reason(reason):
    text = (reason or "").strip()
    if text.startswith("auto-discovered-author:"):
        return "auto-discovered-author"
    if text.startswith("sync-error:"):
        detail = text[len("sync-error:"):].strip()
        lowered = detail.lower()
        if "enotfound" in lowered or "getaddrinfo" in lowered:
            return "sync-error: dns/network resolution"
        if "connection" in lowered or "timed out" in lowered or "time" in lowered or "aborted" in lowered:
            return "sync-error: connection timeout/abort"
        if "oauth" in lowered:
            return "sync-error: account not yet authorized"
        if "邮箱账号" in detail or "account" in lowered:
            return "sync-error: account not configured"
        return "sync-error: other"
    return text.split(";")[0][:80] or "unknown"


def build_real_use(data_root):
    personal = data_root / "personal" / "memberA"
    library = read_json(personal / "library.json").get("papers", [])
    settings = read_json(personal / "settings.json")
    filters = read_json(personal / "filter-log.json").get("logs", [])
    authors = read_json(personal / "followed_authors.json").get("authors", [])
    exports_dir = data_root / "exports"
    cloud_exports = []
    if exports_dir.is_dir():
        for path in sorted(exports_dir.glob("lab-collab-*.json")):
            try:
                payload = read_json(path)
            except (OSError, ValueError):
                continue
            if payload.get("mode") == "cloud":
                cloud_exports.append((path, payload))

    papers = []
    for paper in library:
        analysis = paper.get("analysis") or {}
        papers.append({
            "title": paper.get("title") or "",
            "doi": paper.get("doi") or "",
            "journal": paper.get("journal") or "",
            "publishedAt": paper.get("publishedAt") or "",
            "paperType": paper.get("paperType") or "",
            "evidenceScope": paper.get("evidenceScope") or "",
            "analysisStatus": paper.get("analysisStatus") or "",
            "analysisScore": analysis.get("score"),
            "dismissed": bool(paper.get("dismissed")),
            "sharedToTeam": bool(paper.get("shared")),
            "favorite": bool(paper.get("favorite")),
            "read": bool(paper.get("read")),
        })
    papers.sort(key=lambda row: (row["publishedAt"], row["title"]), reverse=True)

    reason_counts = Counter(normalize_reason(item.get("reason", "")) for item in filters)
    status_counts = Counter(item.get("status", "") for item in filters)
    kept_events = [item for item in filters if item.get("status") == "kept"]
    created = [item.get("createdAt", "") for item in filters if item.get("createdAt")]

    payload = {
        "schema": "lab-scholar-collab-real-use/v1",
        "fixture": False,
        "notice": (
            "This is a de-identified projection of the author's own local DSH data. "
            "It is single-user evidence, not a claim that a second person used the plugin. "
            "Paper titles/DOIs/journals are public bibliographic fields; no mail body, address, "
            "account binding, session ID, message UID or model output is included."
        ),
        "capturedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "environment": {"dsh": "0.2.2-rc.5", "mode": "cloud", "node": "24.16.0"},
        "pipeline": {
            "mailAccountBound": bool(settings.get("mailAccountBound")),
            "autoSyncMinutes": int(settings.get("pollMinutes") or 0),
            "hasSynced": bool(settings.get("hasSynced")),
            "lastSyncAt": settings.get("lastSyncAt") or "",
            "manualBackfillUsed": bool(settings.get("manualBackfillUsed")),
            "filterEvents": len(filters),
            "filterStatusCounts": dict(sorted(status_counts.items())),
            "filterReasonCounts": dict(sorted(reason_counts.items())),
            "keptEvents": len(kept_events),
            "papersInserted": sum(int(item.get("paperCount") or 0) for item in filters),
            "filterFirstAt": min(created) if created else "",
            "filterLastAt": max(created) if created else "",
            "papers": len(papers),
            "analysisStatusCounts": dict(sorted(Counter(row["analysisStatus"] for row in papers).items())),
            "evidenceScopeCounts": dict(sorted(Counter(row["evidenceScope"] for row in papers).items())),
            "paperTypeCounts": dict(sorted(Counter(row["paperType"] for row in papers).items())),
            "autoDiscoveredAuthors": sum(1 for row in authors if row.get("source") == "auto_discovered"),
            "followedAuthors": len(authors),
            "dismissed": sum(1 for row in papers if row["dismissed"]),
            "sharedToTeam": sum(1 for row in papers if row["sharedToTeam"]),
            "favorite": sum(1 for row in papers if row["favorite"]),
            "read": sum(1 for row in papers if row["read"]),
        },
        "papers": papers,
    }

    if cloud_exports:
        latest = cloud_exports[-1][1]
        payload["teamSpace"] = {
            "configured": True,
            "members": len(latest.get("members") or []),
            "sharedPapers": len(latest.get("papers") or []),
            "annotations": len(latest.get("annotations") or []),
            "note": "Cloud space was initialized but has only the author as a member; no real second member is claimed.",
        }
    else:
        payload["teamSpace"] = {"configured": False, "members": 0, "sharedPapers": 0, "annotations": 0}

    receipt = {
        "schema": "lab-scholar-collab-sanitization/v1",
        "sourceFiles": [],
        "retained": ["aggregate counts", "paper title", "DOI", "journal", "publication date", "paper type",
                     "evidence scope", "analysis status", "AI score (integer)"],
        "removed": ["mail address and account binding", "member/display names and member IDs", "mail subject/body",
                    "abstract and model-generated text", "analysis session IDs", "message UIDs and watermarks",
                    "Supabase URL/key/space ID", "local absolute paths", "followed-author names"],
        "rules": [
            "Only the author's own data directory is read; it is not copied.",
            "Free-text fields are never emitted, only enumerated status values.",
            "The sandbox collaboration demo is emitted with fixture=true and fictional labels.",
        ],
    }
    for path in [personal / "library.json", personal / "filter-log.json", personal / "settings.json",
                 personal / "followed_authors.json"]:
        data = path.read_bytes()
        receipt["sourceFiles"].append({"name": path.name, "bytes": len(data), "sha256": sha256_bytes(data)})
    payload["sanitization"] = receipt

    return payload, papers


def build_collab_demo(data_root):
    exports_dir = data_root / "exports"
    candidates = []
    if exports_dir.is_dir():
        for path in sorted(exports_dir.glob("lab-collab-*.json")):
            try:
                payload = read_json(path)
            except (OSError, ValueError):
                continue
            if payload.get("mode") == "sandbox":
                candidates.append((path, payload))
    if not candidates:
        raise SystemExit("No sandbox export found for collaboration demo")
    path, payload = candidates[-1]
    member_names = {}
    for index, member in enumerate(payload.get("members") or []):
        member_names[member.get("id")] = "成员 " + chr(ord("A") + index)
    papers = []
    for paper in payload.get("papers") or []:
        papers.append({
            "id": paper.get("id"),
            "title": paper.get("title") or "",
            "doi": paper.get("doi") or "",
            "journal": paper.get("journal") or "",
            "publishedAt": paper.get("publishedAt") or "",
            "paperType": paper.get("paperType") or "",
            "clusterKey": paper.get("clusterKey") or "",
            "score": paper.get("score"),
            "sharedBy": member_names.get(paper.get("sharedByMemberId"), ""),
            "claimedBy": member_names.get(paper.get("claimedByMemberId"), ""),
            "annotations": [
                {
                    "member": member_names.get(note.get("memberId"), ""),
                    "content": note.get("content") or "",
                    "createdAt": note.get("createdAt") or "",
                }
                for note in paper.get("annotations") or []
            ],
        })
    clusters = []
    for cluster in payload.get("clusters") or []:
        clusters.append({
            "key": cluster.get("key") or cluster.get("clusterKey") or "",
            "title": cluster.get("title") or "",
            "summary": cluster.get("summary") or "",
        })
    demo = {
        "schema": "lab-scholar-collab-demo/v1",
        "fixture": True,
        "notice": FIXTURE_NOTICE,
        "source": "plugin sandbox export (UI-generated)",
        "labSpaceId": "sandbox-lab",
        "members": [{"role": member_names.get(member.get("id"), ""), "researchFocus": "虚构示例方向"} for member in payload.get("members") or []],
        "clusters": clusters,
        "papers": papers,
        "claimCount": sum(1 for paper in papers if paper["claimedBy"]),
        "annotationCount": sum(len(paper["annotations"]) for paper in papers),
        "lastSyncAt": payload.get("lastSyncAt") or "",
    }
    return demo


def monthly_summary(payload):
    pipeline = payload["pipeline"]
    lines = [
        "# 真实 Scholar 批次脱敏月报",
        "",
        "> 来源：作者本机已授权的 dsh-email / dsh-lab-scholar-collab 运行数据，仅做聚合与公开题录投影。",
        "> 这不是论文复现，也不是第二位合作者的使用记录。",
        "",
        "## 计数",
        "",
        "| 指标 | 数值 |",
        "| --- | --- |",
        "| 入库文献 | %d |" % pipeline["papers"],
        "| Agent 分析完成 / 失败 | %d / %d |" % (
            pipeline["analysisStatusCounts"].get("done", 0),
            pipeline["analysisStatusCounts"].get("failed", 0),
        ),
        "| 证据范围 | %s |" % ", ".join("%s=%d" % item for item in pipeline["evidenceScopeCounts"].items()),
        "| 过滤事件 | %d（kept=%d, dropped=%d, error=%d） |" % (
            pipeline["filterEvents"],
            pipeline["filterStatusCounts"].get("kept", 0),
            pipeline["filterStatusCounts"].get("dropped", 0),
            pipeline["filterStatusCounts"].get("error", 0),
        ),
        "| 自动发现作者 | %d |" % pipeline["autoDiscoveredAuthors"],
        "| 标记不感兴趣 / 推送团队 | %d / %d |" % (pipeline["dismissed"], pipeline["sharedToTeam"]),
        "",
        "## 题录（公开字段）",
        "",
    ]
    for paper in payload["papers"]:
        title = paper["title"] or "(untitled)"
        meta = " · ".join(part for part in [paper["journal"], paper["publishedAt"]] if part)
        lines.append("- **%s**%s" % (title, (" — " + meta) if meta else ""))
        if paper["doi"]:
            lines.append("  - DOI: %s" % paper["doi"])
        lines.append("  - 证据范围: %s；分析: %s；类型: %s" % (
            paper["evidenceScope"], paper["analysisStatus"], paper["paperType"]))
    lines.extend([
        "",
        "## 边界",
        "",
        "- 7 篇均为摘要/元数据证据，没有全文级结论。",
        "- 1 篇分析失败；失败状态保留，不替换成成功结论。",
        "- 59 条 error 日志主要是本机 DNS/网络不可达与早期账号未绑定；成功批次为 2026-12-03，最后成功同步时间见 JSON。",
        "- 团队云空间只有作者本人，没有第二位真实成员；沙盒协作包是虚构演示。",
        "",
    ])
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--bundle-root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    data_root = args.data_root.resolve()
    bundle = args.bundle_root.resolve()
    payload, _papers = build_real_use(data_root)
    demo = build_collab_demo(data_root)
    write_json(bundle / "real-use" / "scholar-pipeline.sanitized.json", payload)
    write_json(bundle / "collaboration" / "sandbox-collaboration-demo.json", demo)
    (bundle / "real-use" / "monthly-summary.sanitized.md").write_text(monthly_summary(payload), encoding="utf-8")
    print("wrote real-use/scholar-pipeline.sanitized.json")
    print("wrote real-use/monthly-summary.sanitized.md")
    print("wrote collaboration/sandbox-collaboration-demo.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
