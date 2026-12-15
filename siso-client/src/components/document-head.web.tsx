export type DocumentHeadProps = {
  title: string;
  description?: string;
};

/**
 * Sets the page `<title>` and description on the web. React 19 hoists these elements into
 * `<head>`, both in the browser and in the static HTML from `expo export`. `expo-router/head`
 * is not used because Expo SDK 58's static renderer drops its tags, so the exported pages
 * would have no title. Render at most one per screen.
 */
export function DocumentHead({ title, description }: DocumentHeadProps) {
  return (
    <>
      <title>{title}</title>
      {description ? <meta name="description" content={description} /> : null}
      <meta property="og:title" content={title} />
      {description ? <meta property="og:description" content={description} /> : null}
    </>
  );
}
