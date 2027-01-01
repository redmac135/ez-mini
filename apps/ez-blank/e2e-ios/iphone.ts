import { simulatedIphone } from '../../../packages/native/testing/simulator';

const iphone = simulatedIphone({
	name: 'Blank',
	id: 'ca.ethanzhao.blank',
	tests: new URL('.', import.meta.url)
});

export default iphone.prepare;
export const runOnIphone = iphone.run;
