// WebRTC peers need a native module that doesn't exist for this Node build. TCP peers, trackers and DHT don't.
export const RTCPeerConnection = undefined;
export const RTCSessionDescription = undefined;
export const RTCIceCandidate = undefined;
export default {};
