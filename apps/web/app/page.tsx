import { CLASH_RESOURCES } from '@drivegrid/shared';

const resources = new Intl.ListFormat('en', { type: 'disjunction' }).format(CLASH_RESOURCES);

export default function HomePage() {
  return (
    <main style={{ maxWidth: '36rem', margin: '0 auto', padding: '4rem 1.5rem', lineHeight: 1.5 }}>
      <h1>DriveGrid</h1>
      <p>No {resources} is ever booked twice for the same time.</p>
    </main>
  );
}
