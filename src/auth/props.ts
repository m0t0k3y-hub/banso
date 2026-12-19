import { z } from "zod";

/**
 * OAuth トークンの props（docs/basic-design.md 4.4.1）。
 * 認可判断は毎リクエストこの値だけで行う。ツール引数や AI の申告で上書きさせない。
 */
export const AuthPropsSchema = z
  .object({
    user_id: z.string().min(1),
    workspace_id: z.string().min(1),
    role: z.enum(["client", "provider"]),
    provider_role: z.enum(["owner", "staff"]).nullable(),
  })
  .refine((p) => (p.role === "client" ? p.provider_role === null : p.provider_role !== null), {
    message: "provider_role must be set only for providers",
  });

export type AuthProps = z.infer<typeof AuthPropsSchema>;
export type ClientProps = AuthProps & { role: "client"; provider_role: null };
export type ProviderProps = AuthProps & { role: "provider"; provider_role: "owner" | "staff" };

export function parseAuthProps(value: unknown): AuthProps | null {
  const result = AuthPropsSchema.safeParse(value);
  return result.success ? result.data : null;
}
