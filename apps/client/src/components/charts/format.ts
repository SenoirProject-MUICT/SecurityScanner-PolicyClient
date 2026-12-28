export const formatCount = (value: number) => value.toLocaleString('en-US')

/** A width that holds the longest of these texts in tabular figures, so every row can keep the same room. */
export const widthFor = (texts: string[]) => `${texts.reduce((most, text) => Math.max(most, text.length), 1)}ch`
