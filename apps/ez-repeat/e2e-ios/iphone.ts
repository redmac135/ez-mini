import { simulatedIphone } from '../../../packages/native/testing/simulator';

const iphone = simulatedIphone({
	name: 'Repeat',
	id: 'ca.ethanzhao.repeat',
	tests: new URL('.', import.meta.url)
});

export default iphone.prepare;
export const runOnIphone = iphone.run;
