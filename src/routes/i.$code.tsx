import { createFileRoute } from "@tanstack/react-router";
import { InviteAcceptPage } from "../components/sync/InviteAcceptPage";
import {
  RouteErrorView,
  RoutePendingView,
} from "../components/layout/RouteStateViews";

const ShortPairingRouteComponent = () => {
  const { code } = Route.useParams();
  return <InviteAcceptPage pairingCode={code} />;
};

export const Route = createFileRoute("/i/$code")({
  component: ShortPairingRouteComponent,
  pendingComponent: RoutePendingView,
  errorComponent: RouteErrorView,
});
