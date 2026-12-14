import { handleReview } from "./edge.ts";

Deno.serve((request) =>
  handleReview(request, {
    SUPABASE_URL: Deno.env.get("SUPABASE_URL"),
    SUPABASE_ANON_KEY: Deno.env.get("SUPABASE_ANON_KEY"),
    LLM_API_KEY: Deno.env.get("LLM_API_KEY"),
    LLM_MODEL: Deno.env.get("LLM_MODEL"),
    LLM_BASE_URL: Deno.env.get("LLM_BASE_URL"),
  }),
);
