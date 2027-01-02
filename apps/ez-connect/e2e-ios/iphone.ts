import { simulatedIphone } from '../../../packages/native/testing/simulator';

const iphone = simulatedIphone({
	name: 'Connect',
	id: 'ca.ethanzhao.connect',
	tests: new URL('.', import.meta.url)
});

export default iphone.prepare;
export const runOnIphone = iphone.run;
