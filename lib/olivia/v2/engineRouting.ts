export function isDirectToolExecutionEnabled(value = process.env.OLIVIA_DIRECT_TOOL_EXECUTION): boolean {
  return value?.trim() !== "0";
}

export function resolveOliviaEngineRoute(input: { deterministicAction?: boolean; databaseFastPath?: boolean }) {
  const reason = input.deterministicAction ? "deterministic_action"
    : input.databaseFastPath ? "database_fast_path" : "conversation";
  const useHermes = reason === "conversation";
  return {
    requestedEngine: "hermes" as const,
    actualEngine: useHermes ? "hermes" as const : "legacy" as const,
    useHermes,
    directToolExecutionEnabled: isDirectToolExecutionEnabled(),
    reason,
  };
}
