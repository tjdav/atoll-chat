require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'AtollCapacitorCallUI'
  s.version = package['version']
  s.summary = package['description']
  s.license = 'AGPL-3.0-only'
  s.homepage = 'https://atoll.chat'
  s.author = 'Atoll'
  s.source = { :path => '.' }
  s.source_files = 'ios/Sources/**/*.{swift,h,m,c,cc,mm,cpp}'
  s.resources = 'ios/Sources/CallUIPlugin/Resources/*.wav'
  s.ios.deployment_target = '14.0'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'
end
