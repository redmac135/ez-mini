import { startFakeApi as start, type FakeRoute } from '../../../packages/native/testing/fake-api';
import { FakeDevice, FakeServer, type FakeAccount } from '../e2e/support/fake-server';

/** The website tests' fake API (e2e/support/fake-server.ts) on a real port. */
export function startFakeApi(server: FakeServer, account: FakeAccount) {
	const website = server as unknown as {
		handle(device: FakeDevice, route: FakeRoute): Promise<void>;
	};
	class Device extends FakeDevice {
		override signIn() {
			super.signIn(account, { active: true });
		}
	}
	return start(
		account.email,
		() => new Device(server),
		(device, route) => website.handle(device, route)
	);
}
