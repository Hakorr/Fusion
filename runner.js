'use strict';
const workerUrl = new URL('./app/assets/engines/Fusion/fusionWorker.js', location.href);
workerUrl.searchParams.set('identitySeed', new URL(location.href).searchParams.get('identitySeed'));
workerUrl.searchParams.set('standardUci', '1');
const worker = new Worker(workerUrl, { type: 'module' });
worker.onmessage = event => {
    if(typeof event.data === 'string') window.fusionBridge.line(event.data);
};
worker.onerror = event => window.fusionBridge.error(event.message || 'Engine worker stopped');
worker.onmessageerror = () => window.fusionBridge.error('Could not read the engine worker response');
window.fusionBridge.onCommand(command => worker.postMessage(command));
window.fusionBridge.ready();
