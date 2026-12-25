import ServiceGrid from "@/components/ServiceGrid";
import DashboardSurface from "@/components/edit/DashboardSurface";

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { page } = await searchParams;
  return (
    <div
      className="dashboard-grid"
    >
      <DashboardSurface requested={page}>
        <ServiceGrid requested={page} />
      </DashboardSurface>
    </div>
  );
}
