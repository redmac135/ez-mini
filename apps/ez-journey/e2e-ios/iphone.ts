import { simulatedIphone } from '../../../packages/native/testing/simulator';

const iphone = simulatedIphone({
	name: 'Journey',
	id: 'ca.ethanzhao.journey',
	tests: new URL('.', import.meta.url),
	allowed: ['location']
});

export default iphone.prepare;
export const runOnIphone = iphone.run;
