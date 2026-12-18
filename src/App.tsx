import { lazy, Suspense, type ReactNode } from "react";
import { Seo } from '@/components/Seo';
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { queryClient, queryPersister, CACHE_MAX_AGE, CACHE_BUSTER, shouldPersistQuery } from "@/lib/query-cache";
import { pageLoaders } from "@/lib/route-preload";
import { HoverPreload } from "@/components/HoverPreload";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "@/hooks/useAuth";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { OAuthConsentResume } from "@/components/OAuthConsentResume";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeProvider } from "next-themes";
import { DirectionProvider } from "@radix-ui/react-direction";
import { useScrollRegions } from "@/lib/a11y/scroll-regions";
import { LazyMotion, MotionConfig } from "framer-motion";
import { SessionTimeoutWarning } from "@/components/SessionTimeoutWarning";
import { useCoreData } from "@/hooks/useAppData";
import { applyTextSize, readPreferences } from "@/lib/preferences";

// Eagerly load landing/login (initial pages users see)
import Landing from "./pages/Landing";
import Login from "./pages/Login";

// Lazy load all other pages
const Dashboard = lazy(pageLoaders.dashboard);
const NewCompany = lazy(pageLoaders.newCompany);
const NewPortfolio = lazy(pageLoaders.newPortfolio);
const NewProject = lazy(pageLoaders.newProject);
const ProjectDetail = lazy(pageLoaders.project);
const PortfolioDetail = lazy(pageLoaders.portfolio);
const CompanyDetail = lazy(pageLoaders.company);
const ResetPassword = lazy(pageLoaders.resetPassword);
const UserManagement = lazy(pageLoaders.users);
const Security = lazy(pageLoaders.security);
const SystemAuditLog = lazy(pageLoaders.audit);
const ErrorLog = lazy(pageLoaders.errors);
const AlertsCenter = lazy(pageLoaders.alerts);
const NotFound = lazy(pageLoaders.notFound);
const MobileExpenseCapture = lazy(pageLoaders.mobileExpense);
const ControlCenter = lazy(pageLoaders.controlCenter);
const FinancialOverview = lazy(pageLoaders.finance);
const PartyDetail = lazy(pageLoaders.party);
const Organize = lazy(pageLoaders.organize);
const Settings = lazy(pageLoaders.settings);
const OAuthConsent = lazy(pageLoaders.oauthConsent);

// The text size chosen in Settings applies before the first page paints.
applyTextSize(readPreferences().textSize);


function AppBootstrap({ children }: { children: ReactNode }) {
  // React Query dedupes this with every page-level useCoreData() call.
  useCoreData();
  return <>{children}</>;
}

const PageLoader = () => (
  <div className="min-h-dvh flex items-center justify-center app-surface">
    <div className="pop-in text-center space-y-4">
      <div className="relative w-12 h-12 mx-auto" aria-hidden="true">
        <div className="absolute inset-0 rounded-full border-2 border-border" />
        <div className="absolute inset-0 rounded-full border-2 border-accent border-t-transparent animate-spin" />
        <div className="absolute inset-3 rounded-full gradient-gold-soft" />
      </div>
      <p className="text-sm text-muted-foreground">جاري التحميل...</p>
    </div>
  </div>
);

// The animation engine arrives in its own chunk when a page first animates;
// the landing and login pages use the light `m` components, so the first
// download carries none of it. Pages still using `motion` bring their own.
const loadMotionFeatures = () => import("@/lib/motion-features").then((mod) => mod.default);

// Scrolled tables become reachable by keyboard on every page.
const A11yRuntime = () => {
  useScrollRegions();
  return null;
};

const App = () => (
  <LazyMotion features={loadMotionFeatures}>
    <MotionConfig reducedMotion="user">
    <DirectionProvider dir="rtl">
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister: queryPersister, maxAge: CACHE_MAX_AGE, buster: CACHE_BUSTER, dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery, shouldDehydrateMutation: () => false } }}>
      <AuthProvider>
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <SessionTimeoutWarning />
            <BrowserRouter>
              <Seo />
              <HoverPreload />
              <OAuthConsentResume />
              <A11yRuntime />
              <AppBootstrap>
                <ErrorBoundary fallbackMessage="حدث خطأ في التطبيق. يرجى إعادة تحميل الصفحة.">

                  <Suspense fallback={<PageLoader />}>
                    <Routes>
                      <Route path="/welcome" element={<Landing />} />
                      <Route path="/login" element={<Login />} />
                      <Route path="/login/code" element={<Login />} />
                      <Route path="/reset-password" element={<ResetPassword />} />
                      <Route path="/" element={<ProtectedRoute><ErrorBoundary><Dashboard /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/companies/new" element={<ProtectedRoute><NewCompany /></ProtectedRoute>} />
                      <Route path="/company/:id" element={<ProtectedRoute><ErrorBoundary><CompanyDetail /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/company/:id/party/:partyId" element={<ProtectedRoute><ErrorBoundary><PartyDetail /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/portfolio/new" element={<ProtectedRoute><NewPortfolio /></ProtectedRoute>} />
                      <Route path="/portfolio/:id" element={<ProtectedRoute><ErrorBoundary><PortfolioDetail /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/project/new" element={<ProtectedRoute><NewProject /></ProtectedRoute>} />
                      <Route path="/project/:id" element={<ProtectedRoute><ErrorBoundary><ProjectDetail /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/users" element={<ProtectedRoute><UserManagement /></ProtectedRoute>} />
                      <Route path="/security" element={<ProtectedRoute><Security /></ProtectedRoute>} />
                      <Route path="/alerts" element={<ProtectedRoute><ErrorBoundary><AlertsCenter /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/audit" element={<ProtectedRoute><SystemAuditLog /></ProtectedRoute>} />
                      <Route path="/errors" element={<ProtectedRoute><ErrorLog /></ProtectedRoute>} />
                      <Route path="/finance" element={<ProtectedRoute><FinancialOverview /></ProtectedRoute>} />
                      <Route path="/control-center" element={<ProtectedRoute><ControlCenter /></ProtectedRoute>} />
                      <Route path="/settings" element={<ProtectedRoute><ErrorBoundary><Settings /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/organize" element={<ProtectedRoute><ErrorBoundary><Organize /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/m/expense/new" element={<ProtectedRoute><ErrorBoundary><MobileExpenseCapture /></ErrorBoundary></ProtectedRoute>} />
                      <Route path="/.lovable/oauth/consent" element={<ErrorBoundary fallbackMessage="تعذّر فتح طلب الربط. أعد المحاولة من المساعد."><OAuthConsent /></ErrorBoundary>} />
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </Suspense>
                </ErrorBoundary>
              </AppBootstrap>
            </BrowserRouter>
          </TooltipProvider>
        </ThemeProvider>
      </AuthProvider>
    </PersistQueryClientProvider>
    </DirectionProvider>
    </MotionConfig>
  </LazyMotion>
);

export default App;
