import { AppShell } from '@/layout/AppShell';
import { AuthGate } from '@/components/AuthGate';

function App() {
  return (
    <AuthGate>
      <AppShell />
    </AuthGate>
  );
}

export default App;
