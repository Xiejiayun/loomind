export function captureMetrics() {
  const points: AnalyticsEngineDataPoint[] = [];
  const dataset: AnalyticsEngineDataset = { writeDataPoint(point) { if (point) points.push(point); } };
  const records = () => points.map(({ blobs = [], doubles = [], indexes = [] }) => ({
    schema: blobs[0], event: blobs[1], route: blobs[2], method: blobs[3], outcome: blobs[4], request_id: blobs[5],
    tier: blobs[6], provider: blobs[7], duration_ms: doubles[0], status: doubles[1], document_bytes: doubles[2],
    revision: doubles[3], first_text_ms: doubles[4], output_bytes: doubles[5], app_sample_interval: doubles[6], index: indexes[0],
  }));
  return { dataset, points, records };
}
