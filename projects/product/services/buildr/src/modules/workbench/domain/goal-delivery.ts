export type DeliveryTask = {
  workspaceId: string;
  taskId: string;
  complete: boolean;
  commits: { repositoryId: string; hash: string }[];
};
export type SpaceConditions = {
  scope: string;
  revision: number;
  platforms: string[];
  remaining: string[];
  upgradeRequired: boolean;
  needsAcceptance: boolean;
  keep: boolean;
};
export type DeliveryPlan = {
  expected: string;
  requirements: string[];
  spaces: SpaceConditions[];
  tasks: DeliveryTask[];
  runs: { id: string; run?: string; request: string }[];
  gap?: string;
  inclusion?: 'included' | 'partial' | 'excluded' | 'unknown';
  checked?: string;
  checkedEvidence?: string;
  checkedSources?: string;
  serviceRetries?: number;
  observation?: { reason: string; at: number };
  retryAt?: number;
};
export type DeliveryFact = {
  at: string;
  method: string;
  version: string;
  keep: boolean;
  publication?: { identity: string; tag: string; commit?: string; evidence?: string; platforms?: string[]; source?: string };
};
