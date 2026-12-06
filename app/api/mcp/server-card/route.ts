import { sigRankServerCard, serverCardResponse } from "@/lib/mcp/discovery-cards";

export const revalidate = 3600;

export function GET() {
  return serverCardResponse(sigRankServerCard);
}
