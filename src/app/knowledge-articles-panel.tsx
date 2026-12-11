"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Role = "owner" | "admin" | "agent";

type KnowledgeItem = {
  id: string;
  title: string;
  category: string;
  description: string | null;
  updated_at: string;
};

type KnowledgeVersion = {
  id: string;
  item_id: string;
  version_number: number;
  content: string;
  status: string;
  created_at: string;
  created_by: string;
  review_notes: string | null;
  index_status: string;
  index_attempts: number;
  index_error: string | null;
  indexed_at: string | null;
};

type ReviewEvent = {
  id: string;
  item_id: string;
  version_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  notes: string | null;
  created_at: string;
};

type Props = {
  businessId: string;
};

type Action =
  | "edit"
  | "submit"
  | "return"
  | "approve"
  | "publish"
  | "archive"
  | "restore";

const ADMIN_ROLES: Role[] = ["owner", "admin"];

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

function statusClass(status: string) {
  switch (status) {
    case "active":
      return "bg-green-500/10 text-green-400";
    case "approved":
      return "bg-blue-500/10 text-blue-400";
    case "in_review":
      return "bg-amber-500/10 text-amber-400";
    case "archived":
    case "superseded":
      return "bg-slate-700 text-slate-300";
    case "failed":
      return "bg-red-500/10 text-red-400";
    default:
      return "bg-slate-800 text-slate-300";
  }
}

export default function KnowledgeArticlesPanel({ businessId }: Props) {
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [versions, setVersions] = useState<KnowledgeVersion[]>([]);
  const [events, setEvents] = useState<ReviewEvent[]>([]);
  const [role, setRole] = useState<Role | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyVersionId, setBusyVersionId] = useState<string | null>(null);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [editingVersionId, setEditingVersionId] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  const loadArticles = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(
        `/api/knowledge/articles?businessId=${encodeURIComponent(businessId)}`,
        { cache: "no-store" },
      );
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error ?? "Unable to load knowledge articles.");
      }

      setItems(result.items ?? []);
      setVersions(result.versions ?? []);
      setEvents(result.events ?? []);
      setRole(result.role ?? null);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Unable to load knowledge articles.",
      );
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void Promise.resolve().then(loadArticles);
  }, [loadArticles]);

  const versionsByItem = useMemo(() => {
    const grouped: Record<string, KnowledgeVersion[]> = {};

    for (const version of versions) {
      if (!grouped[version.item_id]) grouped[version.item_id] = [];
      grouped[version.item_id].push(version);
    }

    return grouped;
  }, [versions]);

  async function performAction(
    version: KnowledgeVersion,
    action: Action,
    extra: { content?: string; notes?: string } = {},
  ) {
    setError("");
    setMessage("");
    setBusyVersionId(version.id);

    try {
      const response = await fetch("/api/knowledge/lifecycle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          versionId: version.id,
          action,
          ...extra,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error ?? "The knowledge operation failed.");
      }

      setMessage(result.message ?? "Knowledge article updated successfully.");
      setEditingVersionId(null);
      setDraftContent("");
      setReviewNotes("");
      await loadArticles();
    } catch (actionError) {
      setError(
        actionError instanceof Error
          ? actionError.message
          : "The knowledge operation failed.",
      );
    } finally {
      setBusyVersionId(null);
    }
  }

  function startEditing(version: KnowledgeVersion) {
    setEditingVersionId(version.id);
    setDraftContent(version.content);
    setError("");
    setMessage("");
  }

  const canReview = role !== null && ADMIN_ROLES.includes(role);

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">Knowledge articles</h3>
          <p className="mt-1 text-sm text-slate-400">
            Manage article drafts, reviews, published versions, and history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadArticles()}
          disabled={loading || busyVersionId !== null}
          className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {message && (
        <p className="mt-4 text-sm text-green-400" role="status">
          {message}
        </p>
      )}

      {error && (
        <p className="mt-4 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="mt-6 text-sm text-slate-400">Loading articles...</p>
      ) : items.length === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-slate-700 p-5 text-sm text-slate-400">
          No knowledge articles yet. Upload a business document above to
          generate draft articles for review.
        </p>
      ) : (
        <div className="mt-5 space-y-3">
          {items.map((item) => {
            const itemVersions = versionsByItem[item.id] ?? [];
            const expanded = expandedItemId === item.id;

            return (
              <div
                key={item.id}
                className="rounded-lg border border-slate-800 bg-slate-950/50"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedItemId(expanded ? null : item.id)
                  }
                  className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left"
                >
                  <div>
                    <p className="font-medium text-slate-100">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {item.category.replaceAll("_", " ")} ·{" "}
                      {itemVersions.length} version
                      {itemVersions.length === 1 ? "" : "s"} · Updated{" "}
                      {new Date(item.updated_at).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="text-sm text-blue-400">
                    {expanded ? "Hide versions −" : "View versions +"}
                  </span>
                </button>

                {expanded && (
                  <div className="space-y-4 border-t border-slate-800 p-4">
                    {item.description && (
                      <p className="text-sm text-slate-400">
                        {item.description}
                      </p>
                    )}

                    {itemVersions.length === 0 ? (
                      <p className="text-sm text-slate-500">
                        No versions found.
                      </p>
                    ) : (
                      itemVersions.map((version) => {
                        const busy = busyVersionId === version.id;
                        const editing = editingVersionId === version.id;
                        const versionEvents = events.filter(
                          (event) => event.version_id === version.id,
                        );

                        return (
                          <div
                            key={version.id}
                            className="rounded-lg border border-slate-800 p-4"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium">
                                  Version {version.version_number}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-1 text-xs ${statusClass(version.status)}`}
                                >
                                  {version.status.replaceAll("_", " ")}
                                </span>
                              </div>
                              <span className="text-xs text-slate-500">
                                {formatDate(version.created_at)}
                              </span>
                            </div>

                            {editing ? (
                              <div className="mt-4 space-y-3">
                                <textarea
                                  value={draftContent}
                                  onChange={(event) =>
                                    setDraftContent(event.target.value)
                                  }
                                  rows={8}
                                  maxLength={100000}
                                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-slate-200 outline-none focus:border-blue-500"
                                />
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={busy || !draftContent.trim()}
                                    onClick={() =>
                                      void performAction(version, "edit", {
                                        content: draftContent,
                                      })
                                    }
                                    className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium hover:bg-blue-500 disabled:opacity-50"
                                  >
                                    {busy ? "Saving..." : "Save draft"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingVersionId(null);
                                      setDraftContent("");
                                    }}
                                    className="rounded-lg border border-slate-700 px-3 py-2 text-xs"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-300">
                                {version.content}
                              </p>
                            )}

                            {version.review_notes && (
                              <p className="mt-3 rounded-lg bg-slate-800/70 p-3 text-xs text-slate-300">
                                Review note: {version.review_notes}
                              </p>
                            )}

                            <div className="mt-3 text-xs text-slate-500">
                              Indexing: {version.index_status}
                              {version.index_attempts > 0 &&
                                ` · ${version.index_attempts} attempt(s)`}
                              {version.index_error &&
                                ` · ${version.index_error}`}
                            </div>

                            {!editing && (
                              <div className="mt-4 flex flex-wrap gap-2">
                                {version.status === "draft" && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busy || busyVersionId !== null}
                                      onClick={() => startEditing(version)}
                                      className="rounded-lg border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800 disabled:opacity-50"
                                    >
                                      Edit draft
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy || busyVersionId !== null}
                                      onClick={() =>
                                        void performAction(version, "submit")
                                      }
                                      className="rounded-lg border border-blue-500 px-3 py-2 text-xs text-blue-400 hover:bg-blue-500/10 disabled:opacity-50"
                                    >
                                      Submit for review
                                    </button>
                                  </>
                                )}

                                {canReview && version.status === "in_review" && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busy || busyVersionId !== null}
                                      onClick={() =>
                                        void performAction(version, "approve")
                                      }
                                      className="rounded-lg bg-blue-600 px-3 py-2 text-xs hover:bg-blue-500 disabled:opacity-50"
                                    >
                                      Approve
                                    </button>
                                    <div className="flex min-w-full flex-wrap gap-2">
                                      <input
                                        value={reviewNotes}
                                        onChange={(event) =>
                                          setReviewNotes(event.target.value)
                                        }
                                        maxLength={5000}
                                        placeholder="Reason or feedback for returning this draft"
                                        className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs outline-none focus:border-blue-500"
                                      />
                                      <button
                                        type="button"
                                        disabled={
                                          busy ||
                                          busyVersionId !== null ||
                                          !reviewNotes.trim()
                                        }
                                        onClick={() =>
                                          void performAction(version, "return", {
                                            notes: reviewNotes,
                                          })
                                        }
                                        className="rounded-lg border border-amber-500 px-3 py-2 text-xs text-amber-400 disabled:opacity-50"
                                      >
                                        Return to draft
                                      </button>
                                    </div>
                                  </>
                                )}

                                {canReview && version.status === "approved" && (
                                  <button
                                    type="button"
                                    disabled={busy || busyVersionId !== null}
                                    onClick={() =>
                                      void performAction(version, "publish")
                                    }
                                    className="rounded-lg bg-green-600 px-3 py-2 text-xs hover:bg-green-500 disabled:opacity-50"
                                  >
                                    Publish
                                  </button>
                                )}

                                {canReview &&
                                  ["active", "superseded"].includes(
                                    version.status,
                                  ) && (
                                    <button
                                      type="button"
                                      disabled={busy || busyVersionId !== null}
                                      onClick={() =>
                                        void performAction(version, "archive")
                                      }
                                      className="rounded-lg border border-red-500/60 px-3 py-2 text-xs text-red-400 disabled:opacity-50"
                                    >
                                      Archive
                                    </button>
                                  )}

                                {canReview &&
                                  ["active", "superseded", "archived"].includes(
                                    version.status,
                                  ) && (
                                    <button
                                      type="button"
                                      disabled={busy || busyVersionId !== null}
                                      onClick={() => {
                                        if (
                                          window.confirm(
                                            "Restore this historical version as a new draft?",
                                          )
                                        ) {
                                          void performAction(version, "restore");
                                        }
                                      }}
                                      className="rounded-lg border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800 disabled:opacity-50"
                                    >
                                      Restore as draft
                                    </button>
                                  )}

                                {busy && (
                                  <span className="self-center text-xs text-slate-400">
                                    Working...
                                  </span>
                                )}
                              </div>
                            )}

                            {versionEvents.length > 0 && (
                              <div className="mt-4 border-t border-slate-800 pt-3">
                                <p className="text-xs font-medium text-slate-400">
                                  Version activity
                                </p>
                                <ul className="mt-2 space-y-2">
                                  {versionEvents.map((event) => (
                                    <li
                                      key={event.id}
                                      className="text-xs text-slate-500"
                                    >
                                      {event.event_type.replaceAll("_", " ")}
                                      {event.from_status && event.to_status
                                        ? ` · ${event.from_status} → ${event.to_status}`
                                        : ""}
                                      {" · "}
                                      {formatDate(event.created_at)}
                                      {event.notes ? ` · ${event.notes}` : ""}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-5 border-t border-slate-800 pt-4">
        <button
          type="button"
          onClick={() => setShowHistory((current) => !current)}
          className="text-sm text-blue-400 hover:text-blue-300"
        >
          {showHistory ? "Hide audit history" : "View audit history"}
        </button>

        {showHistory && (
          <div className="mt-3 space-y-2">
            {events.length === 0 ? (
              <p className="text-sm text-slate-500">
                No review activity recorded yet.
              </p>
            ) : (
              events.map((event) => (
                <div
                  key={event.id}
                  className="rounded-lg bg-slate-950 p-3 text-xs text-slate-400"
                >
                  <p className="font-medium text-slate-300">
                    {event.event_type.replaceAll("_", " ")}
                  </p>
                  <p className="mt-1">
                    {event.from_status && event.to_status
                      ? `${event.from_status} → ${event.to_status} · `
                      : ""}
                    {formatDate(event.created_at)}
                  </p>
                  {event.notes && <p className="mt-1">{event.notes}</p>}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}
