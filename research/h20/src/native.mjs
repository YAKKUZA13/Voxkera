// Native transport uses the same content and checksum as the ARV job.
self.onmessage = ({ data }) => {
  let sum = 0;
  for (const string of data) {
    if (string.length !== 80 || !string.startsWith('h20:') || string.at(-1) !== 'u') {
      throw new Error('Unexpected wire payload');
    }
    sum += Number(string.slice(4, 14));
  }
  self.postMessage({ entries: data.length, sum });
};
