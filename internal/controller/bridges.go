package controller

import "net/http"

// Bridges is the user's Taucho Bridges: small boxes on the home network that
// run commands for LAN-only devices.
type Bridges struct{ s *session }

type Bridge struct {
	Id              string `json:"id"`
	Name            string `json:"name"`
	Serial          string `json:"serial"`
	Status          string `json:"status"` // online, offline, never_seen
	LastSeenAt      string `json:"last_seen_at"`
	FirmwareVersion string `json:"firmware_version"`
	DeviceCount     int    `json:"device_count"`
	PairedAt        string `json:"paired_at"`
	CreatedAt       string `json:"created_at"`
	UpdatedAt       string `json:"updated_at"`
}

type listBridgesResponse struct {
	Bridges []Bridge `json:"bridges"`
}

// ListBridges returns the user's bridges. It returns an empty list when the
// API has no bridge endpoint yet or the call fails, so pages still render.
func (ctl Bridges) ListBridges() []Bridge {
	var result listBridgesResponse
	ctl.s.apiRequest(&result, http.MethodGet, "/bridges")
	if result.Bridges == nil {
		return []Bridge{}
	}
	return result.Bridges
}
