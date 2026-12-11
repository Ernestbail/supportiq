import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { indexNextPublishedKnowledgeVersion } from "@/lib/vector/index-published-knowledge";


const MAX_JOBS_PER_RUN = 1;

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  const suppliedSecret = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  if (!secret || !suppliedSecret) return false;

  const expected = Buffer.from(secret);
  const supplied = Buffer.from(suppliedSecret);

  return (
    expected.length === supplied.length &&
    timingSafeEqual(expected, supplied)
  );
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const outcomes: string[] = [];

  try {
    for (let job = 0; job < MAX_JOBS_PER_RUN; job++) {
      const result = await indexNextPublishedKnowledgeVersion();
      outcomes.push(result.status);

      if (result.status === "idle") break;
    }

    return NextResponse.json({
      success: true,
      processedJobs: outcomes.filter((status) => status !== "idle").length,
      outcomes,
    });
  } catch (error) {
    console.error("Published knowledge indexing runner failed:", error);

    return NextResponse.json(
      { error: "Indexing runner failed. Check server logs." },
      { status: 500 },
    );
  }
}
