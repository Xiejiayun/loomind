export function pitchExporter(createDelivery, exportPptx) {
  return async (snapshot) => {
    const { deck, sourceSnapshot } = createDelivery(snapshot, "zh", "light");
    const offline = (item) => JSON.parse(JSON.stringify(item, (key, value) =>
      (key === "externalUrl" || key === "imageUrl") && !value?.startsWith("data:") ? undefined : value));
    let delivery;
    const bytes = await exportPptx(offline(snapshot.document), offline(deck), "decision.pptx", {
      sheetId: snapshot.sheetId, locale: "zh", appearance: "light", outputMode: "uint8array", sourceSnapshot,
      onDeliveryReport: (report) => { delivery = report; },
    });
    if (!bytes?.length) throw new Error("Presentation export did not return a file.");
    return { bytes, delivery };
  };
}
