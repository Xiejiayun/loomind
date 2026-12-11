/**
 * Small, audited catalogue records for opaque image identifiers. These are
 * source data, not translations or inferred image-to-node assignments.
 * Add a record only with a pinned authoritative source and its object identity.
 */
export const IMAGE_CATALOGUE_RECORDS = [{
  collection: "National Gallery of Art",
  objectId: "61379",
  sourceUrl: "https://www.nga.gov/artworks/61379-woman-parasol-madame-monet-and-her-son",
  title: "Woman with a Parasol - Madame Monet and Her Son",
  creator: "Claude Monet",
  imageUrls: ["https://api.nga.gov/iiif/99758d9d-c10b-4d02-a198-7e49afb1f3a6"],
  provenance: {
    dataset: "https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/16889609de01c435d74ecc5563864f8c367b130f/data/published_images.csv",
    imageId: "99758d9d-c10b-4d02-a198-7e49afb1f3a6",
    depictsObjectId: "61379",
    viewType: "primary",
    openAccess: true,
    verifiedOn: "2026-12-11",
  },
}] as const;
