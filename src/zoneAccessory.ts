import type {
  API,
  Characteristic,
  CharacteristicValue,
  HAP,
  Logger,
  PlatformAccessory,
  Service,
  WithUUID,
} from 'homebridge';
import type { UnoClient } from './unoClient.js';
import type { ZoneConfig } from './unoProtocol.js';

type SensorService =
  | HAP['Service']['ContactSensor']
  | HAP['Service']['MotionSensor']
  | HAP['Service']['SmokeSensor']
  | HAP['Service']['CarbonMonoxideSensor'];
type SensorCharacteristic = WithUUID<new () => Characteristic>;

/** One alarm zone as a HomeKit contact, motion, smoke or carbon monoxide sensor. */
export class ZoneAccessory {
  private readonly service: Service;
  private readonly characteristic: SensorCharacteristic;

  constructor(
    private readonly api: API,
    accessory: PlatformAccessory,
    private readonly client: UnoClient,
    private readonly zone: ZoneConfig,
    private readonly log: Logger,
  ) {
    const { Characteristic, Service } = this.api.hap;

    accessory.getService(Service.AccessoryInformation)
      ?.setCharacteristic(Characteristic.Manufacturer, 'EyezOn')
      .setCharacteristic(Characteristic.Model, 'EnvisaLink UNO Zone')
      .setCharacteristic(Characteristic.SerialNumber, `zone-${zone.zoneNumber}`);

    const [serviceType, characteristic] = this.serviceForSensorType();
    this.characteristic = characteristic;
    this.service = accessory.getService(serviceType)
      ?? accessory.addService(serviceType, zone.name);

    this.service.getCharacteristic(characteristic)
      .onGet(() => {
        if (!this.client.isOnline()) {
          // Not "closed": the plugin does not know. The Home app shows "No Response".
          throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        return this.toHomeKit(this.client.isZoneFaulted(zone.zoneNumber));
      });

    client.on('zoneUpdate', (update) => {
      if (update.zoneNumber !== zone.zoneNumber) {
        return;
      }
      this.log.debug(`Zone ${zone.zoneNumber} (${zone.name}): ${update.faulted ? 'faulted' : 'restored'}`);
      this.service.updateCharacteristic(this.characteristic, this.toHomeKit(update.faulted));
    });
  }

  private serviceForSensorType(): [SensorService, SensorCharacteristic] {
    const { Characteristic, Service } = this.api.hap;
    switch (this.zone.sensorType) {
      case 'motion':
        return [Service.MotionSensor, Characteristic.MotionDetected];
      case 'smoke':
        return [Service.SmokeSensor, Characteristic.SmokeDetected];
      case 'co':
        return [Service.CarbonMonoxideSensor, Characteristic.CarbonMonoxideDetected];
      default:
        return [Service.ContactSensor, Characteristic.ContactSensorState];
    }
  }

  /** A faulted zone means: door open, motion detected, smoke or CO detected. */
  private toHomeKit(faulted: boolean): CharacteristicValue {
    const { Characteristic } = this.api.hap;
    switch (this.zone.sensorType) {
      case 'motion':
        return faulted;
      case 'smoke':
        return faulted
          ? Characteristic.SmokeDetected.SMOKE_DETECTED
          : Characteristic.SmokeDetected.SMOKE_NOT_DETECTED;
      case 'co':
        return faulted
          ? Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL
          : Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL;
      default:
        return faulted
          ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
          : Characteristic.ContactSensorState.CONTACT_DETECTED;
    }
  }
}
