declare const PORT_AT_BUILD: number;

export const COMPANION_HOST = "127.0.0.1";
export const COMPANION_PORT = PORT_AT_BUILD;
export const COMPANION_URL = `http://${COMPANION_HOST}:${COMPANION_PORT}`;
export const WORKSPACE_HEADER = "X-Logic-Sim-Workspace";

export interface WorkspaceIdentity {
  workspaceId: string;
}

export interface WorkspaceInfo extends WorkspaceIdentity {
  placementCounts: true;
}

/** Its own route, so `/circuits` stays the plain list older editors expect. An older companion answers 404. */
export const LEFT_OUT_PATH = "/circuits/left-out";
