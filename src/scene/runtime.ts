/**
 * Lazy Three.js runtime loader residing strictly in the rendering layer.
 * Ensures Three.js is isolated into its dedicated production chunk without
 * coupling into src/engine/.
 */
export interface ThreeRuntimeInfo {
  readonly revision: string
}

export async function probeThreeRuntime(): Promise<ThreeRuntimeInfo> {
  const three = await import('three')
  return {
    revision: `r${three.REVISION}`,
  }
}
