import { useState } from 'react'
import './App.css'

import ImpactAnalytics from './components/analytics/ImpactAnalytics'
import { AuthProvider } from './components/auth/AuthContext'
import AuthGate from './components/auth/AuthGate'
import AuthStatusBar from './components/auth/AuthStatusBar'
import { useAuth } from './components/auth/useAuth'
import ExternalNotificationPreferences from './components/notifications/ExternalNotificationPreferences'
import NotificationBell from './components/notifications/NotificationBell'
import ActivityHistory from './pages/ActivityHistory'
import Collection from './pages/Collection'
import Shelter from './pages/Shelter'
import Volunteer from './pages/Volunteer'

function AppShell() {
  const [activePage, setActivePage] = useState('Overview')
  const { isRequired, roles } = useAuth()

  const canAccess = (requiredRole) =>
    !isRequired || roles.includes('ADMIN') || roles.includes(requiredRole)

  const canShelter = canAccess('SHELTER')
  const canCollection = canAccess('COLLECTION')
  const canVolunteer = canAccess('VOLUNTEER')

  return (
    <div className="app">
      <aside className="sidebar">
        <h2 className="logo">Blanket Run</h2>
        <p className="tagline">Winter Relief Network</p>

        <nav>
          <button onClick={() => setActivePage('Overview')}>
            Overview
          </button>

          {canShelter && (
            <button onClick={() => setActivePage('Shelter')}>
              Shelter Dashboard
            </button>
          )}

          {canCollection && (
            <button onClick={() => setActivePage('Collection')}>
              Collection Points
            </button>
          )}

          {canVolunteer && (
            <button onClick={() => setActivePage('Volunteer')}>
              Volunteer Dashboard
            </button>
          )}

          <button onClick={() => setActivePage('Activity History')}>
            Activity History
          </button>

          <button onClick={() => setActivePage('Impact Analytics')}>
            Impact Analytics
          </button>

          <button onClick={() => setActivePage('Notification Settings')}>
            Notification Settings
          </button>
        </nav>
      </aside>

      <main className="main-content">
        <header>
          <h2>{activePage}</h2>

          <div className="header-actions">
            <NotificationBell />
            <AuthStatusBar />
          </div>
        </header>

        <section className="content">
          {activePage === 'Overview' && (
            <div>
              <h1>Make warmth go further.</h1>

              <p>
                A shared platform connecting shelters,
                collection points and volunteers.
              </p>

              <h2>Choose your workspace</h2>

              <div className="cards">
                {canShelter && (
                  <div className="card">
                    <h3>Shelter</h3>
                    <p>Create and track supply requests.</p>
                    <button onClick={() => setActivePage('Shelter')}>
                      Open Dashboard
                    </button>
                  </div>
                )}

                {canCollection && (
                  <div className="card">
                    <h3>Collection Point</h3>
                    <p>Manage available supplies.</p>
                    <button onClick={() => setActivePage('Collection')}>
                      Open Dashboard
                    </button>
                  </div>
                )}

                {canVolunteer && (
                  <div className="card">
                    <h3>Volunteer</h3>
                    <p>Connect available stock with shelter needs.</p>
                    <button onClick={() => setActivePage('Volunteer')}>
                      Open Dashboard
                    </button>
                  </div>
                )}

                <div className="card">
                  <h3>Activity History</h3>
                  <p>Review platform events and lifecycle updates.</p>
                  <button onClick={() => setActivePage('Activity History')}>
                    View Activity
                  </button>
                </div>

                <div className="card">
                  <h3>Impact Analytics</h3>
                  <p>Track deliveries, demand coverage, and durations.</p>
                  <button onClick={() => setActivePage('Impact Analytics')}>
                    Open Analytics
                  </button>
                </div>

                <div className="card">
                  <h3>Email Alerts</h3>
                  <p>Manage AWS SNS public alert preferences and consent.</p>
                  <button onClick={() => setActivePage('Notification Settings')}>
                    Manage Alerts
                  </button>
                </div>
              </div>
            </div>
          )}

          {activePage === 'Shelter' && canShelter && <Shelter />}

          {activePage === 'Collection' && canCollection && <Collection />}

          {activePage === 'Volunteer' && canVolunteer && <Volunteer />}

          {activePage === 'Activity History' && <ActivityHistory />}

          {activePage === 'Impact Analytics' && <ImpactAnalytics />}

          {activePage === 'Notification Settings' && (
            <ExternalNotificationPreferences />
          )}
        </section>
      </main>
    </div>
  )
}

function App() {
  return (
    <AuthProvider>
      <AuthGate>
        <AppShell />
      </AuthGate>
    </AuthProvider>
  )
}

export default App
