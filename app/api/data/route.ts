import { NextResponse } from "next/server";
import { ensureDb, readDb } from "@/lib/db";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, must-revalidate" };

export async function GET() {
  const data = await ensureDb();
  return NextResponse.json(data, { headers: NO_STORE_HEADERS });
}

export async function POST() {
  const data = await readDb();
  return NextResponse.json(data, { headers: NO_STORE_HEADERS });
}
