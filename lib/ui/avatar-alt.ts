/** Alt text for operator avatars; never "undefined avatar" or " avatar". */
export function avatarAlt(name: string | null | undefined): string {
  const n = typeof name === "string" ? name.trim() : "";
  return `${n || "Operator"} avatar`;
}
