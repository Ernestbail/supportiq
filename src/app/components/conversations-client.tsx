"use client";

import { useCallback, useEffect, useState } from "react";

type Conversation = {
  id: string;
  channel: string;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  assigned_to: string | null;
  last_message_at: string | null;
  created_at: string;
};

type ConversationMessage = {
  id: string;
  sender_type: string;
  visibility: "public" | "internal";
  content: string;
  created_at: string;
};

type ConversationDetail = {
  id: string;
  channel: string;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  assigned_to: string | null;
};

export default function ConversationsClient({
  businessId,
}: {
  businessId: string;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [content, setContent] = useState("");
  const [visibility, setVisibility] = useState<"public" | "internal">("public");
  const [error, setError] = useState("");

  const loadConversations = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(
        `/api/conversations?businessId=${encodeURIComponent(businessId)}`,
        { cache: "no-store" }
      );
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Unable to load conversations.");
      }

      setConversations(result.conversations ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load conversations."
      );
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  const openConversation = useCallback(
    async (conversationId: string) => {
      setDetailLoading(true);
      setError("");

      try {
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}?businessId=${encodeURIComponent(businessId)}`,
          { cache: "no-store" }
        );
        const result = await response.json();

        if (!response.ok) {
          throw new Error(result.error || "Unable to load conversation.");
        }

        setSelected(result.conversation);
        setMessages(result.messages ?? []);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Unable to load conversation."
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [businessId]
  );

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  async function sendMessage() {
    if (!selected || !content.trim() || sending) return;

    setSending(true);
    setError("");

    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(selected.id)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            businessId,
            content: content.trim(),
            visibility,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Unable to send message.");
      }

      setMessages((current) => [...current, result.message]);
      setContent("");
      await loadConversations();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to send message."
      );
    } finally {
      setSending(false);
    }
  }

  function formatDate(value: string | null) {
    if (!value) return "No activity";
    return new Date(value).toLocaleString();
  }

  return (
    <div className="flex min-h-[650px] flex-1 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">
            Conversation Inbox
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Manage customer conversations and staff communication.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConversations()}
          disabled={loading}
          className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="grid min-h-[550px] flex-1 gap-4 lg:grid-cols-3">
        <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
          <div className="border-b border-slate-800 p-4">
            <h3 className="font-medium text-white">
              Conversations ({conversations.length})
            </h3>
          </div>

          <div className="max-h-[650px] overflow-y-auto">
            {loading && conversations.length === 0 ? (
              <p className="p-4 text-sm text-slate-400">Loading conversations...</p>
            ) : conversations.length === 0 ? (
              <p className="p-4 text-sm text-slate-400">
                No conversations yet.
              </p>
            ) : (
              conversations.map((conversation) => (
                <button
                  type="button"
                  key={conversation.id}
                  onClick={() => void openConversation(conversation.id)}
                  className={`w-full border-b border-slate-800 p-4 text-left hover:bg-slate-800 ${
                    selected?.id === conversation.id ? "bg-slate-800" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-white">
                      {conversation.customer_name ||
                        conversation.customer_email ||
                        "Unknown customer"}
                    </span>
                    <span className="text-xs text-slate-400">
                      {conversation.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    {conversation.channel} · {formatDate(conversation.last_message_at)}
                  </p>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="flex min-h-[550px] flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900 lg:col-span-2">
          {!selected ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-400">
              Select a conversation to view its messages.
            </div>
          ) : (
            <>
              <div className="border-b border-slate-800 p-4">
                <h3 className="font-semibold text-white">
                  {selected.customer_name ||
                    selected.customer_email ||
                    "Customer conversation"}
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  {selected.customer_email || "No email provided"}
                  {selected.customer_phone
                    ? ` · ${selected.customer_phone}`
                    : ""}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {selected.status.replaceAll("_", " ")} · {selected.channel}
                </p>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {detailLoading ? (
                  <p className="text-sm text-slate-400">Loading messages...</p>
                ) : messages.length === 0 ? (
                  <p className="text-sm text-slate-400">No messages yet.</p>
                ) : (
                  messages.map((message) => (
                    <div
                      key={message.id}
                      className={`max-w-[85%] rounded-xl p-3 ${
                        message.visibility === "internal"
                          ? "border border-amber-500/30 bg-amber-500/10"
                          : message.sender_type === "customer"
                            ? "bg-slate-800"
                            : message.sender_type === "staff"
                              ? "ml-auto bg-blue-600/20"
                              : "bg-slate-800/70"
                      }`}
                    >
                      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="capitalize">
                          {message.sender_type}
                        </span>
                        {message.visibility === "internal" && (
                          <span className="font-medium text-amber-400">
                            Internal note · Staff only
                          </span>
                        )}
                        <span>{formatDate(message.created_at)}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm text-slate-100">
                        {message.content}
                      </p>
                    </div>
                  ))
                )}
              </div>

              <div className="space-y-3 border-t border-slate-800 p-4">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibility("public")}
                    className={`rounded-lg px-3 py-2 text-xs ${
                      visibility === "public"
                        ? "bg-blue-600 text-white"
                        : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    Public reply
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility("internal")}
                    className={`rounded-lg px-3 py-2 text-xs ${
                      visibility === "internal"
                        ? "bg-amber-600 text-white"
                        : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    Internal note
                  </button>
                </div>

                <textarea
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  maxLength={20000}
                  rows={4}
                  placeholder={
                    visibility === "public"
                      ? "Write a reply to the customer..."
                      : "Write a private note for your team..."
                  }
                  className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-white outline-none focus:border-blue-500"
                />

                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500">
                    {visibility === "public"
                      ? "Visible to the customer"
                      : "Only visible to authorized staff"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void sendMessage()}
                    disabled={sending || !content.trim() || detailLoading}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {sending
                      ? "Saving..."
                      : visibility === "public"
                        ? "Send reply"
                        : "Save note"}
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
