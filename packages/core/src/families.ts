/** Which botanical family a genus belongs to, for crop rotation. Only genera a home garden is likely to meet. */
const GENERA: Record<string, string> = {
  Amaryllidaceae: "Allium",
  Amaranthaceae: "Amaranthus Atriplex Beta Chenopodium Spinacia",
  Apiaceae: "Anethum Anthriscus Apium Carum Coriandrum Cryptotaenia Cuminum Daucus Foeniculum Levisticum Pastinaca Petroselinum",
  Asparagaceae: "Asparagus",
  Asteraceae: "Achillea Arctium Artemisia Aster Calendula Carthamus Centaurea Chamaemelum Chrysanthemum Cichorium Cosmos Cynara Dahlia Echinacea Glebionis Helianthus Lactuca Matricaria Rudbeckia Scorzonera Tagetes Tragopogon Zinnia",
  Boraginaceae: "Borago Symphytum",
  Brassicaceae: "Armoracia Barbarea Brassica Diplotaxis Eruca Lepidium Lobularia Matthiola Nasturtium Raphanus Wasabia",
  Caprifoliaceae: "Valerianella",
  Caryophyllaceae: "Silene",
  Convolvulaceae: "Ipomoea",
  Cucurbitaceae: "Benincasa Citrullus Cucumis Cucurbita Lagenaria Luffa Momordica Sechium",
  Ericaceae: "Vaccinium",
  Fabaceae: "Arachis Cicer Glycine Lablab Lathyrus Lens Lupinus Medicago Phaseolus Pisum Trifolium Vicia Vigna",
  Grossulariaceae: "Ribes",
  Lamiaceae: "Agastache Lavandula Melissa Mentha Monarda Nepeta Ocimum Origanum Perilla Rosmarinus Salvia Satureja Thymus",
  Malvaceae: "Abelmoschus Alcea Hibiscus Malva",
  Montiaceae: "Claytonia Montia",
  Moraceae: "Ficus",
  Onagraceae: "Clarkia",
  Papaveraceae: "Eschscholzia Papaver",
  Plantaginaceae: "Antirrhinum Digitalis Plantago",
  Poaceae: "Avena Hordeum Secale Triticum Zea",
  Polygonaceae: "Fagopyrum Rheum Rumex",
  Portulacaceae: "Portulaca",
  Ranunculaceae: "Delphinium Nigella",
  Rosaceae: "Fragaria Malus Prunus Pyrus Rosa Rubus Sanguisorba",
  Rutaceae: "Citrus",
  Solanaceae: "Capsicum Nicotiana Petunia Physalis Solanum",
  Tropaeolaceae: "Tropaeolum",
  Violaceae: "Viola",
  Vitaceae: "Vitis",
};
const BY_GENUS = new Map(Object.entries(GENERA).flatMap(([family, genera]) => genera.split(" ").map((g) => [g.toLowerCase(), family] as const)));

export function familyFromLatin(latin: string | undefined): string | null {
  const genus = latin?.replace(/^\s*[×x]\s+/, "").trim().split(/\s+/)[0]?.toLowerCase();
  return (genus && BY_GENUS.get(genus)) || null;
}
