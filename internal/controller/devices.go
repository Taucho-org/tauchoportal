package controller

import (
	"net/http"
	"net/url"
)

type Devices struct{ s *session }

type Device struct {
	Id               string            `json:"id"`
	UserId           int               `json:"user_id"`
	Name             string            `json:"name"`
	Brand            string            `json:"brand"`
	ProductId        string            `json:"product_id"`
	ProductName      string            `json:"product_name"`
	Room             string            `json:"room"`
	IsConfigured     bool              `json:"is_configured"`
	Status           string            `json:"status"`
	DeviceIdentifier map[string]string `json:"device_identifier"`
	DeviceGroupId    string            `json:"device_group_id"`
	SupportedActions []string          `json:"supported_actions"`
	// Capabilities are the template categories of the device's product
	// (catalog + discovery-reported); they decide its actions.
	Capabilities []string `json:"capabilities"`
	// RequiresBridge: the device only works on the local network and runs
	// through a Taucho Bridge.
	RequiresBridge bool `json:"requires_bridge"`
	// BridgeId is the Taucho Bridge this LAN device runs through (empty: none).
	BridgeId   string `json:"bridge_id"`
	BridgeName string `json:"bridge_name"`
	// CloudRoute is "hue_cloud" when a Hue device runs through the user's
	// Hue account (no Taucho Bridge needed).
	CloudRoute string `json:"cloud_route"`
	CreatedAt  string `json:"created_at"`
	UpdatedAt  string `json:"updated_at"`
}

type GetDeviceResponse = Device
type CreateDeviceResponse = Device
type UpdateDeviceResponse = Device

type CreateDeviceRequest struct {
	Name             string            `json:"name"`
	Brand            string            `json:"brand"`
	ProductId        string            `json:"product_id"`
	Room             string            `json:"room"`
	DeviceIdentifier map[string]string `json:"device_identifier"`
}

type UpdateDeviceRequest struct {
	Name             string            `json:"name"`
	ProductId        string            `json:"product_id"`
	Room             string            `json:"room"`
	DeviceIdentifier map[string]string `json:"device_identifier"`
}

type DeleteDeviceResponse struct {
	Status string `json:"status"`
}

type TestDeviceRequest struct {
	TemplateId string                 `json:"template_id"`
	Action     string                 `json:"action,omitempty"`
	Params     map[string]interface{} `json:"params"`
}

type TestDeviceResponse struct {
	Status  string `json:"status"`
	Device  string `json:"device"`
	Brand   string `json:"brand"`
	Action  string `json:"action"`
	Message string `json:"message"`
}

func (ctl Devices) ListDevices() []Device {
	var result []Device
	ctl.s.apiRequest(&result, http.MethodGet, "/devices")
	return result
}

func (ctl Devices) CreateDevice(request CreateDeviceRequest) CreateDeviceResponse {
	var result CreateDeviceResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/devices", request)
	return result
}

func (ctl Devices) UpdateDevice(id string, request UpdateDeviceRequest) UpdateDeviceResponse {
	var result UpdateDeviceResponse
	ctl.s.apiRequest(&result, http.MethodPatch, "/devices/update?id="+url.QueryEscape(id), request)
	return result
}

func (ctl Devices) DeleteDevice(id string) DeleteDeviceResponse {
	var result DeleteDeviceResponse
	ctl.s.apiRequest(&result, http.MethodDelete, "/devices?id="+url.QueryEscape(id))
	return result
}

func (ctl Devices) TestDevice(id string, request TestDeviceRequest) TestDeviceResponse {
	var result TestDeviceResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/devices/test?id="+url.QueryEscape(id), request)
	return result
}
