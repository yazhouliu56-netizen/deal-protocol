/** 4B /lab 访问门禁（纯判定）：非生产环境放行；生产仅管理员放行。 */
export function isLabAllowed(nodeEnv: string | undefined, isAdmin: boolean): boolean {
  return nodeEnv !== "production" || isAdmin;
}

/** 22A 调试/演示路由统一门禁（/f20、/m20、/landing 与 /lab 同口径）：非生产或管理员放行，其余 404。 */
export const isDebugRouteAllowed = isLabAllowed;
