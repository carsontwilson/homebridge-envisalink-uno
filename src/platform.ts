import type {
  API,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge';
import { UnoClient } from './unoClient.js';
import { PartitionAccessory } from './partitionAccessory.js';
import { ZoneAccessory } from './zoneAccessory.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import type { PluginConfig } from './unoProtocol.js';

export class EnvisalinkUnoPlatform implements DynamicPlatformPlugin {
  /** Accessories restored from Homebridge's cache, by UUID. */
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly config: PluginConfig;
  private client: UnoClient | null = null;

  constructor(
    public readonly log: Logger,
    config: PlatformConfig,
    public readonly api: API,
  ) {
    this.config = config as PluginConfig;

    const { host, password } = this.config;
    if (!host || !password) {
      this.log.error('No IP address or password configured: plugin disabled. Open the plugin settings and run Discover System.');
      return;
    }
    if (!this.config.pin) {
      this.log.warn('No alarm PIN configured: disarming and Night arming from HomeKit will not work.');
    } else if (!/^\d{4,6}$/.test(String(this.config.pin))) {
      this.log.warn('The alarm PIN must be 4 to 6 digits: disarming and Night arming from HomeKit will not work.');
    }

    this.api.on('didFinishLaunching', () => {
      try {
        this.setUp(host, password);
      } catch (err) {
        this.log.error(`Failed to start: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    this.api.on('shutdown', () => this.client?.destroy());
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
  }

  private setUp(host: string, password: string): void {
    const { zones = [], partitionName = 'Home' } = this.config;
    const pin = String(this.config.pin ?? '');
    const client = new UnoClient(host, password, this.log);
    this.client = client;

    const activeUUIDs = new Set<string>();

    const partitionUUID = this.api.hap.uuid.generate(`${PLUGIN_NAME}:partition:1`);
    activeUUIDs.add(partitionUUID);
    new PartitionAccessory(this.api, this.getOrCreateAccessory(partitionUUID, partitionName), client, pin, this.log);

    for (const zone of zones) {
      if (!Number.isInteger(zone.zoneNumber) || zone.zoneNumber < 1 || zone.zoneNumber > 128) {
        this.log.warn(`Skipping zone "${zone.name}": the zone number must be 1 to 128`);
        continue;
      }
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:zone:${zone.zoneNumber}`);
      if (activeUUIDs.has(uuid)) {
        this.log.warn(`Skipping zone "${zone.name}": zone ${zone.zoneNumber} is configured twice`);
        continue;
      }
      activeUUIDs.add(uuid);
      new ZoneAccessory(this.api, this.getOrCreateAccessory(uuid, zone.name), client, zone, this.log);
    }

    // Remove accessories for zones that are no longer configured.
    for (const [uuid, accessory] of this.accessories) {
      if (!activeUUIDs.has(uuid)) {
        this.log.info(`Removing accessory no longer in the configuration: ${accessory.displayName}`);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessories.delete(uuid);
      }
    }

    client.connect();
  }

  private getOrCreateAccessory(uuid: string, name: string): PlatformAccessory {
    const cached = this.accessories.get(uuid);
    if (cached) {
      return cached;
    }
    const accessory = new this.api.platformAccessory(name, uuid);
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessories.set(uuid, accessory);
    return accessory;
  }
}
