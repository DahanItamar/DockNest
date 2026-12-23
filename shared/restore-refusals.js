export const REFUSAL_TEXT = Object.freeze({
  unsupported: 'DockNest cannot restore this kind of Podman or rootless backup yet.',
  host_access: 'This app needs direct access to its server, for example a privileged container, a device or the host network, so DockNest cannot restore it automatically.',
  shared_network: 'This app uses the network of another container, so DockNest cannot restore it automatically.',
  fixed_ip: 'This app uses a fixed IP address, so DockNest cannot restore it automatically.',
  networks: 'This app uses networks that DockNest cannot recreate, so DockNest cannot restore it automatically.',
  container_count: 'This app has more than 30 containers, so DockNest cannot restore it automatically.',
  security: 'This app uses security settings that DockNest cannot copy, so DockNest cannot restore it automatically.',
  profile: 'This app needs its own security profile on the new server. Until it is there, DockNest cannot restore it.',
  folders: 'This app has folders that overlap or have unusual names, so DockNest cannot restore it automatically.',
  other: 'DockNest cannot restore this backup automatically.',
});
