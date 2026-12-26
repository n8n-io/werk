import {CHANGE_AT_COMPUTER} from '@n8n-werk/protocol/host-api/phone-calls';

import {showNotice} from '@/lib/notify';

/** On a phone using the desktop app: says that what was asked for is done on the computer itself. */
export function sayComputerOnly(message = CHANGE_AT_COMPUTER): void {
  showNotice({id: 'computer-only', tone: 'info', title: message});
}
