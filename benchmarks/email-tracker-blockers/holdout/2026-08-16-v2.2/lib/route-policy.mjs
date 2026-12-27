function requestFrameOwner(request) {
  try {
    const frame = request.frame();
    return { frame, page: frame.page() };
  } catch {
    return null;
  }
}

export function classifyHttpRoute(request, state, clientByNavigationRequest) {
  const rawUrl = request.url();
  const client = clientByNavigationRequest.get(rawUrl) ?? null;
  const ownedNavigation = state.currentClientNavigation;
  if (client && ownedNavigation && ownedNavigation.client_id === client.id && ownedNavigation.request_url === rawUrl && request.method() === 'GET' && request.isNavigationRequest()) {
    const owner = requestFrameOwner(request);
    if (owner && ownedNavigation.page === owner.page && owner.frame === owner.page.mainFrame()) return { kind: 'client', raw_url: rawUrl, client };
  }

  const probe = state.currentProbe;
  if (probe && rawUrl === probe.url && request.method() === 'GET' && request.resourceType() === 'image') {
    const owner = requestFrameOwner(request);
    if (owner && probe.page === owner.page) return { kind: 'probe', raw_url: rawUrl, probe };
  }
  return { kind: 'unknown', raw_url: rawUrl };
}
