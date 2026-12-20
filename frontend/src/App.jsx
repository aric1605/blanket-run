
import { useState } from 'react'
import './App.css'

import Shelter from './pages/Shelter'
import Collection from './pages/Collection'
import Volunteer from './pages/Volunteer'
import ActivityHistory from './pages/ActivityHistory'
import NotificationBell from './components/notifications/NotificationBell'

function App() {
  const [activePage, setActivePage] = useState('Overview')

  return (
    <div className="app">
      <aside className="sidebar">
        <h2 className="logo">Blanket Run</h2>
        <p className="tagline">Winter Relief Network</p>

        <nav>
          <button onClick={() => setActivePage('Overview')}>
            Overview
          </button>

          <button onClick={() => setActivePage('Shelter')}>
            Shelter Dashboard
          </button>

          <button onClick={() => setActivePage('Collection')}>
            Collection Points
          </button>

          <button onClick={() => setActivePage('Volunteer')}>
            Volunteer Dashboard
          </button>

          <button onClick={() => setActivePage('Activity History')}>
            Activity History
          </button>
        </nav>
      </aside>

      <main className="main-content">
        <header>
          <h2>{activePage}</h2>

          <div className="header-actions">
            <span>Demo Environment</span>
            <NotificationBell />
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
                <div className="card">
                  <h3>Shelter</h3>
                  <p>Create and track supply requests.</p>
                  <button onClick={() => setActivePage('Shelter')}>
                    Open Dashboard
                  </button>
                </div>

                <div className="card">
                  <h3>Collection Point</h3>
                  <p>Manage available supplies.</p>
                  <button onClick={() => setActivePage('Collection')}>
                    Open Dashboard
                  </button>
                </div>

                <div className="card">
                  <h3>Volunteer</h3>
                  <p>Connect available stock with shelter needs.</p>
                  <button onClick={() => setActivePage('Volunteer')}>
                    Open Dashboard
                  </button>
                </div>
              </div>
            </div>
          )}

          {activePage === 'Shelter' && <Shelter />}

          {activePage === 'Collection' && <Collection />}

          {activePage === 'Volunteer' && <Volunteer />}

          {activePage === 'Activity History' && <ActivityHistory />}
        </section>
      </main>
    </div>
  )
}

export default App
