import { Hono } from "hono";
import type { AppEnv } from "../../http";

/** Tokens that agents sign in with. */
export const agents = new Hono<AppEnv>();
