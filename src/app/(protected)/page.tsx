import ServiceGrid from "@/components/ServiceGrid";

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  const { page: requested } = await searchParams;
  const page = Array.isArray(requested) ? requested[0] : requested;
  return (
    <div
      className="dashboard-grid"
    >
      <ServiceGrid requested={page} withEditor />
    </div>
  );
}
