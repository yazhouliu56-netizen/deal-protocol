/** 4B /lab 访问门禁（纯判定）：非生产环境放行；生产仅管理员放行。 */
export function isLabAllowed(nodeEnv: string | undefined, isAdmin: boolean): boolean {
  return nodeEnv !== "production" || isAdmin;
}
