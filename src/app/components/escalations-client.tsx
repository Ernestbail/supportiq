"use client";

import { useCallback, useEffect, useState } from "react";

type Escalation = {
  id: string;
  conversation_id: string;
  reason: string;
  details: string;
  status: "pending" | "assigned" | "resolved" | "cancelled";
  assigned_to: string | null;
  created_at: string;
};

type TeamMember = {
  user_id: string;
  role: "owner" | "admin" | "agent";
};

type EscalationsClientProps = {
  businessId: string;
};

export default function EscalationsClient({
  businessId,
}: EscalationsClientProps) {
  const [items, setItems] = useState<Escalation[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [currentUserId, setCurrentUserId] = useState("");
  const [currentUserRole, setCurrentUserRole] = useState("");
  const [selectedAssignees, setSelectedAssignees] = useState<
    Record<string, string>
  >({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadEscalations = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(
        `/api/escalations?businessId=${encodeURIComponent(businessId)}`,
        { cache: "no-store" }
      );

      const data: {
        escalations?: Escalation[];
        members?: TeamMember[];
        currentUserId?: string;
        currentUserRole?: string;
        error?: string;
      } = await response.json();

      if (!response.ok) {
        throw new Error(data.error ?? "Unable to load escalations.");
      }

      setItems(data.escalations ?? []);
      setMembers(data.members ?? []);
      setCurrentUserId(data.currentUserId ?? "");
      setCurrentUserRole(data.currentUserRole ?? "");
      setSelectedAssignees((previous) => {
        const next = { ...previous };
        for (const item of data.escalations ?? []) {
          if (!next[item.id]) {
            next[item.id] = item.assigned_to ?? data.currentUserId ?? "";
          }
        }
        return next;
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load escalations."
      );
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void loadEscalations();
  }, [loadEscalations]);

  const updateEscalation = async (
    item: Escalation,
    action: "assign" | "resolve",
    assignedTo?: string
  ) => {
    setBusyId(item.id);
    setActionError(null);

    try {
      const response = await fetch("/api/escalations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          escalationId: item.id,
          action,
          ...(action === "assign" ? { assignedTo } : {}),
        }),
      });

      const data: { error?: string } = await response.json();

      if (!response.ok) {
        throw new Error(data.error ?? "Unable to update escalation.");
      }

      await loadEscalations();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Unable to update escalation."
      );
    } finally {
      setBusyId(null);
    }
  };

  const canAssignOthers =
    currentUserRole === "owner" || currentUserRole === "admin";

  return (
    <section className="flex-1 space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Human Support Escalations</h2>
          <p className="mt-1 text-sm text-slate-400">
            Customer requests requiring attention from your team.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadEscalations()}
          disabled={loading || busyId !== null}
          className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:bg-slate-800 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {(["pending", "assigned", "resolved"] as const).map((status) => (
          <div
            key={status}
            className="rounded-xl border border-slate-800 bg-slate-900 p-5"
          >
            <p className="text-sm capitalize text-slate-400">{status}</p>
            <p className="mt-2 text-2xl font-semibold">
              {items.filter((item) => item.status === status).length}
            </p>
          </div>
        ))}
      </div>

      {loading && (
        <p className="text-sm text-slate-400">Loading escalations...</p>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4">
          <p className="text-sm text-red-300">{error}</p>
          <button
            type="button"
            onClick={() => void loadEscalations()}
            className="mt-3 text-sm text-red-200 underline"
          >
            Try again
          </button>
        </div>
      )}

      {actionError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4">
          <p className="text-sm text-red-300">{actionError}</p>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-10 text-center">
          <h3 className="font-semibold">No escalations yet</h3>
          <p className="mt-2 text-sm text-slate-400">
            Human support requests for this business will appear here.
          </p>
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="space-y-4">
          {items.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-slate-800 bg-slate-900 p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold">
                    {item.reason.replaceAll("_", " ")}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Created {new Date(item.created_at).toLocaleString()}
                  </p>
                </div>

                <span className="rounded-full border border-slate-700 px-3 py-1 text-xs capitalize text-slate-300">
                  {item.status}
                </span>
              </div>

              <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-slate-300">
                {item.details}
              </p>

              <div className="mt-4 border-t border-slate-800 pt-3 text-xs text-slate-500">
                Conversation: {item.conversation_id}
                {item.assigned_to && (
                  <p className="mt-1">
                    Assigned staff ID: {item.assigned_to}
                  </p>
                )}
              </div>

              {(item.status === "pending" || item.status === "assigned") && (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  {canAssignOthers && (
                    <>
                      <select
                        aria-label="Select team member"
                        value={selectedAssignees[item.id] ?? ""}
                        onChange={(event) =>
                          setSelectedAssignees((previous) => ({
                            ...previous,
                            [item.id]: event.target.value,
                          }))
                        }
                        disabled={busyId !== null}
                        className="min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200"
                      >
                        <option value="">Select team member</option>
                        {members.map((member) => (
                          <option key={member.user_id} value={member.user_id}>
                            {member.user_id === currentUserId
                              ? `You (${member.role})`
                              : `${member.role} · ${member.user_id.slice(0, 8)}`}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() =>
                          void updateEscalation(
                            item,
                            "assign",
                            selectedAssignees[item.id]
                          )
                        }
                        disabled={
                          busyId !== null || !selectedAssignees[item.id]
                        }
                        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
                      >
                        {busyId === item.id ? "Saving..." : "Assign"}
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      void updateEscalation(item, "assign", currentUserId)
                    }
                    disabled={busyId !== null || !currentUserId}
                    className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:bg-slate-800 disabled:opacity-50"
                  >
                    Assign to me
                  </button>

                  <button
                    type="button"
                    onClick={() => void updateEscalation(item, "resolve")}
                    disabled={busyId !== null}
                    className="rounded-lg border border-green-700 px-4 py-2 text-sm text-green-300 hover:bg-green-500/10 disabled:opacity-50"
                  >
                    Resolve
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
