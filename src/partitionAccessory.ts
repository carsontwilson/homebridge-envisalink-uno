import type {
  API,
  CharacteristicValue,
  Logger,
  PlatformAccessory,
  Service,
} from 'homebridge';
import type { CommandOutcome, PartitionUpdate, UnoClient } from './unoClient.js';

const PARTITION = 1;
const ISSUES_URL = 'https://github.com/carsontwilson/homebridge-envisalink-uno/issues';

/** The alarm partition as a HomeKit Security System. */
export class PartitionAccessory {
  private readonly service: Service;
  private currentState: CharacteristicValue;
  private targetState: CharacteristicValue;
  private statusFault: CharacteristicValue;
  /** Unrecognised statuses already warned about, so each is logged once. */
  private readonly unknownStatuses = new Set<string>();
  /** The panel's last reported status, e.g. READY or EXIT_DELAY. */
  private panelStatus = '';

  constructor(
    private readonly api: API,
    accessory: PlatformAccessory,
    private readonly client: UnoClient,
    private readonly pin: string,
    private readonly log: Logger,
  ) {
    const { Characteristic, Service } = this.api.hap;

    this.currentState = Characteristic.SecuritySystemCurrentState.DISARMED;
    this.targetState = Characteristic.SecuritySystemTargetState.DISARM;
    this.statusFault = Characteristic.StatusFault.NO_FAULT;

    accessory.getService(Service.AccessoryInformation)
      ?.setCharacteristic(Characteristic.Manufacturer, 'EyezOn')
      .setCharacteristic(Characteristic.Model, 'EnvisaLink UNO')
      .setCharacteristic(Characteristic.SerialNumber, `partition-${PARTITION}`);

    this.service = accessory.getService(Service.SecuritySystem)
      ?? accessory.addService(Service.SecuritySystem);

    this.service.getCharacteristic(Characteristic.SecuritySystemCurrentState)
      .onGet(() => this.whenOnline(this.currentState));

    this.service.getCharacteristic(Characteristic.SecuritySystemTargetState)
      .onGet(() => this.whenOnline(this.targetState))
      .onSet((value) => this.setTargetState(value));

    this.service.getCharacteristic(Characteristic.StatusFault)
      .onGet(() => this.whenOnline(this.statusFault));

    client.on('partitionUpdate', (update) => {
      if (update.partition === PARTITION) {
        this.handlePartitionUpdate(update);
      }
    });

    client.on('commandFailed', (outcome) => {
      if (outcome.partition === PARTITION) {
        this.handleCommandFailed(outcome);
      }
    });

    client.on('commandUnconfirmed', (outcome) => {
      if (outcome.partition === PARTITION) {
        this.handleCommandUnconfirmed(outcome);
      }
    });
  }

  /** Answers HomeKit with "No Response" while the panel's state is unknown. */
  private whenOnline(value: CharacteristicValue): CharacteristicValue {
    if (!this.client.isOnline()) {
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    return value;
  }

  private handlePartitionUpdate(update: PartitionUpdate): void {
    const { Characteristic } = this.api.hap;
    this.panelStatus = update.status;
    const Current = Characteristic.SecuritySystemCurrentState;
    const Target = Characteristic.SecuritySystemTargetState;

    let current: CharacteristicValue;
    let target: CharacteristicValue;

    switch (update.status) {
      case 'READY':
      case 'READY_BYPASS':
      case 'NOT_READY':
        current = Current.DISARMED;
        target = Target.DISARM;
        break;
      case 'ARMED_STAY':
        current = Current.STAY_ARM;
        target = Target.STAY_ARM;
        break;
      case 'ARMED_AWAY':
      case 'ARMED_AWAY_ZERO_ENTRY_DELAY':
        current = Current.AWAY_ARM;
        target = Target.AWAY_ARM;
        break;
      case 'ARMED_STAY_ZERO_ENTRY_DELAY':
        current = Current.NIGHT_ARM;
        target = Target.NIGHT_ARM;
        break;
      case 'IN_ALARM':
        current = Current.ALARM_TRIGGERED;
        target = this.targetState;
        break;
      case 'EXIT_DELAY':
      case 'ENTRY_DELAY':
        // Arming or about to alarm: HomeKit has no state for these, so keep the
        // current state and the target the user asked for.
        current = this.currentState;
        target = this.targetState;
        break;
      default:
        // A status this plugin does not know. Never guess "disarmed": the panel
        // may well be armed. Keep the last known state until a known one arrives.
        if (!this.unknownStatuses.has(update.status)) {
          this.unknownStatuses.add(update.status);
          this.log.warn(
            `Unrecognised partition status ${update.status}: keeping the last known state. ` +
            `Please report it, with what the EyezOn app shows, at ${ISSUES_URL}`,
          );
        }
        current = this.currentState;
        target = this.targetState;
    }

    this.log.debug(`Partition status ${update.status}: current=${current} target=${target}`);

    if (current !== this.currentState) {
      this.currentState = current;
      this.service.updateCharacteristic(Current, current);
    }
    if (target !== this.targetState) {
      this.targetState = target;
      this.service.updateCharacteristic(Target, target);
    }
    if (this.statusFault !== Characteristic.StatusFault.NO_FAULT) {
      this.statusFault = Characteristic.StatusFault.NO_FAULT;
      this.service.updateCharacteristic(Characteristic.StatusFault, this.statusFault);
    }
  }

  /**
   * The UNO refused the command (e.g. arming while a door is open). Put the
   * target back to the real state instead of leaving it on a change that will
   * not happen.
   */
  private handleCommandFailed(outcome: CommandOutcome): void {
    this.log.warn(`The panel refused "${outcome.command}"`);
    this.revertTarget();
  }

  /**
   * The panel never reacted to a command. Show a fault in the Home app and put
   * the target back to the real state.
   */
  private handleCommandUnconfirmed(outcome: CommandOutcome): void {
    const { Characteristic } = this.api.hap;
    this.log.error(`The panel did not confirm "${outcome.command}": showing a fault in the Home app`);

    this.statusFault = Characteristic.StatusFault.GENERAL_FAULT;
    this.service.updateCharacteristic(Characteristic.StatusFault, this.statusFault);
    this.revertTarget();
  }

  private revertTarget(): void {
    const target = this.targetForCurrentState();
    if (target !== this.targetState) {
      this.targetState = target;
      this.service.updateCharacteristic(this.api.hap.Characteristic.SecuritySystemTargetState, target);
    }
  }

  private targetForCurrentState(): CharacteristicValue {
    const Current = this.api.hap.Characteristic.SecuritySystemCurrentState;
    const Target = this.api.hap.Characteristic.SecuritySystemTargetState;
    switch (this.currentState) {
      case Current.STAY_ARM: return Target.STAY_ARM;
      case Current.AWAY_ARM: return Target.AWAY_ARM;
      case Current.NIGHT_ARM: return Target.NIGHT_ARM;
      default: return Target.DISARM;
    }
  }

  private setTargetState(value: CharacteristicValue): void {
    const { HapStatusError, HAPStatus } = this.api.hap;
    const Target = this.api.hap.Characteristic.SecuritySystemTargetState;

    let sent: boolean;
    switch (value) {
      case Target.STAY_ARM:
        this.log.info('HomeKit requested: arm Home (Stay)');
        sent = this.client.sendStayArm(PARTITION);
        break;
      case Target.AWAY_ARM:
        this.log.info('HomeKit requested: arm Away');
        sent = this.client.sendAwayArm(PARTITION);
        break;
      case Target.NIGHT_ARM: {
        this.log.info('HomeKit requested: arm Night (no entry delay, keypad *9 + PIN)');
        const pin = this.requirePin('arm Night');
        // Night is typed on the keypad, and a user code typed while the panel
        // is armed or arming could disarm it. Only type it on a ready panel.
        if (this.panelStatus !== 'READY' && this.panelStatus !== 'READY_BYPASS') {
          this.log.warn(this.panelStatus === 'NOT_READY'
            ? 'Cannot arm Night: the panel is not ready (a zone is open)'
            : `Cannot arm Night while the panel is ${this.describePanelStatus()}: disarm first`);
          // Put the Home app back once HomeKit has finished this request.
          setImmediate(() => this.service.updateCharacteristic(Target, this.targetState));
          return;
        }
        sent = this.client.sendNightArm(pin, PARTITION);
        break;
      }
      case Target.DISARM:
        this.log.info('HomeKit requested: disarm');
        sent = this.client.sendDisarm(this.requirePin('disarm'), PARTITION);
        break;
      default:
        throw new HapStatusError(HAPStatus.INVALID_VALUE_IN_REQUEST);
    }

    if (!sent) {
      // Not connected to the UNO: the Home app shows "No Response".
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    this.targetState = value;
  }

  private describePanelStatus(): string {
    return this.panelStatus ? this.panelStatus.toLowerCase().replace(/_/g, ' ') : 'in an unknown state';
  }

  /** The configured PIN, or a HomeKit error if there is no usable one. */
  private requirePin(action: string): string {
    if (!/^\d{4,6}$/.test(this.pin)) {
      this.log.error(`Cannot ${action}: ${this.pin ? 'the alarm PIN must be 4 to 6 digits' : 'no alarm PIN configured'}`);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
    }
    return this.pin;
  }
}
